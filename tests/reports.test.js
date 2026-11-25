'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path'); const cp = require('child_process');
const { adminApp, cashierOn, key } = require('./helpers');
const dates = require('../src/core/dates'); const { buildXlsx, crc32 } = require('../src/core/xlsx');

const COLA = { name: 'Cola', brand: 'Coca-Cola', category: 'Soft drinks', size: '500ml', openingPacks: 50, bottlesPerPack: 12, bottlesPerCarton: 48, bottlesPerCrate: 24, costPrice: '40', retailPrice: '45', wholesalePrice: '43', lowStockAlert: 60 };
async function world() {
  const ctx = await adminApp(); const { call } = ctx;
  const cola = (await call('products.create', COLA)).data.id;
  const mir = (await call('products.create', { ...COLA, name: 'Mirinda', brand: 'Pepsi', openingPacks: 4, costPrice: '38', retailPrice: '43', wholesalePrice: '41' })).data.id;
  const ali = (await call('customers.create', { name: 'Ali Raza', phone: '0301-1111111', openingBalance: '100' })).data.id;
  const sup = (await call('suppliers.create', { name: 'Pepsi Distributor', phone: '042-1112233', openingBalance: '1000' })).data.id;
  const bill = (extra) => call('sales.create', { idempotencyKey: key(), billType: 'retail', paymentMethod: 'cash', ...extra });
  await bill({ items: [{ productId: cola, unit: 'pack', qty: 2 }] });                                                     // 1080, cost 960
  await bill({ billType: 'wholesale', customerId: ali, paymentMethod: 'credit', items: [{ productId: cola, unit: 'carton', qty: 1 }, { productId: mir, unit: 'piece', qty: 6 }], discount: '10' });   // 2064 + 246 - 10
  const dead = (await bill({ items: [{ productId: mir, unit: 'piece', qty: 1 }] })).data; await call('sales.cancel', { id: dead.id, reason: 'Test' });
  await call('expenses.create', { idempotencyKey: key(), categoryId: 1, description: 'Rent', amount: '300' });
  await call('purchases.create', { idempotencyKey: key(), supplierId: sup, paymentMethod: 'credit', items: [{ productId: cola, unit: 'pack', qty: 1, costPerBottle: '40' }] });
  return { ...ctx, cola, mir, ali, sup };
}
const run = async (call, id, p = {}) => { const r = await call('reports.run', { id, ...p }); assert.equal(r.ok, true, JSON.stringify(r)); return r.data; };

test('sales reports: daily, monthly, yearly agree with each other and with the bills', async () => {
  const { call } = await world(); const today = dates.today();
  const d = await run(call, 'dailySales'); assert.equal(d.rows.length, 1); assert.equal(d.rows[0].date, today); assert.equal(d.rows[0].bills, 2); assert.equal(d.rows[0].gross, 108000 + 206400 + 24600); assert.equal(d.rows[0].discount, 1000);
  assert.equal(d.totals.net, 108000 + 206400 + 24600 - 1000); assert.equal(d.rows[0].credit, 206400 + 24600 - 1000); assert.equal(d.rows[0].profit, d.rows[0].net - d.rows[0].cogs); assert.equal(d.rows[0].cogs, 24 * 4000 + 48 * 4000 + 6 * 3800);
  const m = await run(call, 'monthlySales', { year: today.slice(0, 4) }); assert.equal(m.rows.length, 1); assert.equal(m.totals.net, d.totals.net);
  assert.equal((await run(call, 'yearlySales')).totals.net, d.totals.net); assert.equal((await run(call, 'dailySales', { from: '2000-01-01', to: '2000-12-31' })).rows.length, 0);
});

test('product, brand, retail-vs-wholesale and customer reports add up', async () => {
  const { call } = await world();
  const p = await run(call, 'productSales'); const cola = p.rows.find((r) => r.product.startsWith('Cola')); assert.equal(cola.bottles, 24 + 48); assert.equal(cola.sales, 108000 + 206400); assert.equal(cola.cogs, 72 * 4000); assert.equal(cola.profit, cola.sales - cola.cogs);
  assert.equal(p.rows[0].product.startsWith('Cola'), true, 'sorted by sales'); assert.equal(p.rows.find((r) => r.product.startsWith('Mirinda')).bottles, 6, 'cancelled bill not counted');
  const b = await run(call, 'brandSales'); assert.deepEqual(b.rows.map((r) => r.brand).sort(), ['Coca-Cola', 'Pepsi']); assert.equal(b.totals.sales, p.totals.sales);
  const rw = await run(call, 'retailVsWholesale'); assert.deepEqual(rw.rows.map((r) => [r.type, r.bills]).sort(), [['Retail', 1], ['Wholesale', 1]]);
  const c = await run(call, 'customerSales'); assert.equal(c.rows.find((r) => r.customer === 'Ali Raza').credit, 206400 + 24600 - 1000); assert.equal(c.rows.find((r) => r.customer === 'Walk-in Customer').total, 108000);
});

test('purchase, expense, supplier, customer, stock and low-stock reports', async () => {
  const { call } = await world();
  const pu = await run(call, 'purchases'); assert.equal(pu.rows.length, 1); assert.equal(pu.totals.total, 48000); assert.equal(pu.totals.remaining, 48000);
  const ex = await run(call, 'expenses'); assert.equal(ex.totals.amount, 30000); assert.equal(ex.rows[0].category, 'Shop rent');
  const su = await run(call, 'suppliers'); assert.equal(su.rows[0].balance, 100000 + 48000); assert.equal(su.rows[0].purchases, 48000);
  const cu = await run(call, 'customers'); const ali = cu.rows.find((r) => r.customer === 'Ali Raza'); assert.equal(ali.opening, 10000); assert.equal(ali.balance, 10000 + 206400 + 24600 - 1000);
  const st = await run(call, 'stock'); assert.equal(st.totals.bottles, 600 + 48 + 12 - 72 - 6); assert.equal(st.rows.find((r) => r.product.startsWith('Cola')).bottles, 600 + 12 - 72);
  const sumValue = st.rows.reduce((s, r) => s + r.value, 0); assert.equal(st.totals.value, sumValue);
  const low = await run(call, 'lowStock'); assert.deepEqual(low.rows.map((r) => r.status), ['Low']); assert.match(low.rows[0].product, /Mirinda/);
});

test('profit and loss report: every line follows the formulas', async () => {
  const { call } = await world(); const r = await run(call, 'profitLoss'); const v = (label) => r.rows.find((x) => x.item === label).amount;
  assert.equal(v('Total sales'), 108000 + 4300 + 206400 + 24600, 'every bill ever made, including the one later cancelled');
  assert.equal(v('Less: sales returns (cancelled bills)'), -4300); assert.equal(v('Less: discounts'), -1000); assert.equal(v('Net sales'), 343300 - 4300 - 1000);
  assert.equal(v('Cost of goods sold'), -(72 * 4000 + 6 * 3800), 'the cancelled bill cost is reversed too');
  assert.equal(v('GROSS PROFIT'), v('Net sales') + v('Cost of goods sold')); assert.equal(v('GROSS PROFIT'), 338000 - 310800);
  assert.equal(v('Total expenses'), -30000); assert.equal(v('NET OPERATING PROFIT'), v('GROSS PROFIT') + v('Total expenses')); assert.equal(v('NET OPERATING PROFIT'), 27200 - 30000);
  assert.equal(v('You owe suppliers'), 100000 + 48000); assert.equal(v('Cash in hand'), 108000 - 30000, 'cash sale less the rent; the cancelled cash bill nets to nothing');
  assert.equal(v('Customers owe you'), 10000 + 206400 + 24600 - 1000);
});

test('cost and profit columns are hidden from users without the right (and cashiers cannot open reports at all)', async () => {
  const { call, app } = await world(); const cashier = await cashierOn(app, call);
  assert.equal((await cashier('reports.run', { id: 'dailySales' })).error.code, 'FORBIDDEN'); assert.equal((await cashier('reports.export', { id: 'dailySales' })).error.code, 'FORBIDDEN');
  // give a custom user reports.view but not cost: use the role editor path later; here check the function directly
  const reports = require('../src/core/reports'); const t = reports.run(app.db, 'productSales', {}, { canCost: false });
  assert.ok(!t.columns.some((c) => c.cost) && !t.columns.some((c) => ['cogs', 'profit', 'margin'].includes(c.key))); assert.ok(!('cogs' in t.rows[0]) && !('profit' in t.totals));
  assert.equal((await call('reports.run', { id: 'nothing' })).error.code, 'VALIDATION'); assert.match((await call('reports.run', { id: 'dailySales', from: 'x' })).error.message, /valid date range/);
  assert.ok((await call('reports.list', {})).data.reports.length >= 14);
});

test('Excel export: a real .xlsx that Excel-compatible readers open, with numbers (not text) and totals', async () => {
  const { call } = await world(); const r = (await call('reports.export', { id: 'dailySales' })).data; assert.match(r.filename, /^daily-sales-\d{4}-\d{2}-\d{2}\.xlsx$/);
  const buf = Buffer.from(r.base64, 'base64'); assert.equal(buf.slice(0, 2).toString(), 'PK'); const f = path.join(os.tmpdir(), `bt-${Date.now()}.xlsx`); fs.writeFileSync(f, buf);
  const py = cp.spawnSync('python3', ['-c', `import openpyxl,sys,json\nwb=openpyxl.load_workbook(sys.argv[1]); ws=wb.active\nrows=[[c.value for c in r] for r in ws.iter_rows()]\nprint(json.dumps({'title':ws.title,'rows':rows,'fmt':ws['E5'].number_format}))`, f], { encoding: 'utf8' });
  if (py.status !== 0 && /No module named/.test(py.stderr)) return;       // reader not installed on this machine
  assert.equal(py.status, 0, py.stderr); const x = JSON.parse(py.stdout); assert.equal(x.title, 'Daily sales'); assert.equal(x.rows[0][0], 'Daily sales'); assert.deepEqual(x.rows[3].slice(0, 5), ['Date', 'Bills', 'Sales', 'Discount', 'Net sales']);
  assert.equal(x.rows[4][1], 2); assert.equal(x.rows[4][2], 3390.0 + 0 * 0, 'sales in rupees'); assert.equal(typeof x.rows[4][2], 'number'); assert.equal(x.rows[5][0], 'Total'); assert.equal(x.rows[5][4], x.rows[4][4], 'totals row'); assert.equal(x.fmt, '#,##0.00');
});

test('xlsx writer: awkward text, empty tables and checksums', async () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xCBF43926, 'standard CRC-32 check value');
  const buf = buildXlsx({ title: 'T <&> "x"', columns: [{ key: 'a', label: 'A & B', type: 'text' }, { key: 'm', label: 'M', type: 'money' }], rows: [{ a: 'x<y>&"z"\u0007', m: 12345 }, { a: null, m: null }], totals: { m: 12345 } }, 'Sheet/1?');
  const f = path.join(os.tmpdir(), `bt-w-${Date.now()}.xlsx`); fs.writeFileSync(f, buf);
  const py = cp.spawnSync('python3', ['-c', `import openpyxl,sys\nws=openpyxl.load_workbook(sys.argv[1]).active\nprint(ws.title,'|',ws['A1'].value,'|',ws['A4'].value,'|',ws['B4'].value,'|',ws['B6'].value)`, f], { encoding: 'utf8' });
  if (py.status !== 0 && /No module named/.test(py.stderr)) return; assert.equal(py.status, 0, py.stderr); assert.equal(py.stdout.trim(), 'Sheet 1  | T <&> "x" | x<y>&"z" | 123.45 | 123.45', 'title, text, number and total cells');
  assert.ok(buildXlsx({ title: 'Empty', columns: [{ key: 'a', label: 'A', type: 'text' }], rows: [] }).length > 500);
});

test('daily sheet report exports like any report; profit rows hidden without cost rights', async () => {
  const { call, app } = await world(); const r = await run(call, 'dailySheet', { date: dates.today() }); const v = (l) => r.rows.find((x) => x.item === l)?.amount;
  assert.equal(v('Opening cash'), 0); assert.equal(v('CLOSING CASH'), 108000 - 30000); assert.ok(r.rows.some((x) => x.item.startsWith('Bills made today (2)'))); assert.equal(v('Total expenses of the day (all methods)'), 30000); assert.ok(v('Gross profit') != null);
  const x = (await call('reports.export', { id: 'dailySheet', date: dates.today() })).data; assert.equal(Buffer.from(x.base64, 'base64').slice(0, 2).toString(), 'PK');
  const t = require('../src/core/reports').run(app.db, 'dailySheet', { date: dates.today() }, { canCost: false }); assert.ok(!t.rows.some((q) => /profit/i.test(q.item)));
});
