'use strict';
process.env.TZ = 'Asia/Karachi';
const test = require('node:test'); const assert = require('node:assert/strict');
const load = () => import('../src/renderer/js/receipt.js');

const biz = { name: 'Bismillah Traders', tagline: 'Cold Drinks & Juices', address: 'Amian Abad Road, Mundakey Goraya, Near Gourmet Bakers', phone: '03421224370' };
const sale = (extra = {}) => ({
  id: 1, invoiceNo: 'B-0007', timestamp: '2026-11-16T20:30:00.000Z', billType: 'retail', status: 'posted', paymentMethod: 'cash', cashier: 'Haji Owner',
  customer: { id: 2, name: 'Ali Raza', phone: '0301-1111111', address: 'Goraya', isWalkIn: false },
  items: [{ lineNo: 1, name: 'Cola (Coca-Cola) 500ml', unit: 'pack', unitQty: 2, unitSize: 12, bottles: 24, unitPrice: 54000, lineTotal: 108000 },
    { lineNo: 2, name: 'Mirinda (Pepsi) 500ml', unit: 'piece', unitQty: 3, unitSize: 1, bottles: 3, unitPrice: 4300, lineTotal: 12900 }],
  subtotal: 120900, discount: 900, total: 120000, paid: 50000, remaining: 70000, prevBalance: 25000, newBalance: 95000, ...extra });

test('80 mm receipt carries everything the master prompt asks for', async () => {
  const { buildReceiptHtml } = await load();
  const html = buildReceiptHtml({ sale: sale(), business: biz, width: '80', logo: 'data:image/png;base64,AAAA', footer: 'Thank you!', dateFormat: 'DD/MM/YYYY' });
  for (const t of ['Bismillah Traders', 'Amian Abad Road', '03421224370', 'B-0007', '17/11/2026', '1:30 AM', 'Ali Raza', '0301-1111111', 'Cola (Coca-Cola) 500ml', '2 packs (24 btl) x 540.00', '1,080.00',
    '3 bottles x 43.00', 'Discount', '- 9.00', '1,200.00', 'Remaining', '700.00', 'Previous balance', '250.00', 'New balance', '950.00', 'Thank you!', 'data:image/png;base64,AAAA']) {
    assert.ok(html.includes(t), 'receipt should contain: ' + t);
  }
  assert.ok(html.includes('size: 80mm auto')); assert.ok(html.includes('width:72mm'));
  assert.ok(!html.includes('CANCELLED'));
});

test('58 mm is narrower; walk-in receipts have no customer balances; cancelled bills are stamped', async () => {
  const { buildReceiptHtml } = await load();
  const w58 = buildReceiptHtml({ sale: sale(), business: biz, width: '58' }); assert.ok(w58.includes('size: 58mm auto') && w58.includes('width:48mm'));
  const walk = buildReceiptHtml({ sale: sale({ customer: { name: 'Walk-in Customer', phone: '', isWalkIn: true }, remaining: 0, paid: 120000 }), business: biz, width: '80' });
  assert.ok(walk.includes('Walk-in') && !walk.includes('Previous balance') && !walk.includes('Remaining'));
  assert.ok(buildReceiptHtml({ sale: sale({ status: 'cancelled' }), business: biz, width: '80' }).includes('CANCELLED'));
});

test('A4 invoice has a full table, totals, balances and signature lines', async () => {
  const { buildReceiptHtml } = await load();
  const html = buildReceiptHtml({ sale: sale(), business: biz, width: 'A4', footer: 'Thanks' });
  for (const t of ['size: A4', 'Bill to', 'Rate (Rs.)', 'Amount (Rs.)', 'Customer signature', 'Authorised signature', 'Previous balance', 'New balance', '1,200.00']) assert.ok(html.includes(t), t);
});

test('customer-supplied text can never inject markup into a printout', async () => {
  const { buildReceiptHtml, buildStatementHtml, esc } = await load();
  const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const html = buildReceiptHtml({ sale: sale({ customer: { name: evil, phone: '"><b>', isWalkIn: false }, items: [{ ...sale().items[0], name: evil }] }), business: { ...biz, name: evil }, width: '80', footer: evil });
  assert.ok(!html.includes('<script>') && !html.includes('<img src=x'), 'raw tags must not survive'); assert.ok(html.includes('&lt;script&gt;'));
  const st = buildStatementHtml({ party: { name: evil, phone: '', address: '' }, ledger: { rows: [], summary: { opening: 0, totalBilled: 0, totalPayments: 0, balance: 0 } }, business: biz });
  assert.ok(!st.includes('<script>')); assert.equal(esc(`a&b<"'>`), 'a&amp;b&lt;&quot;&#39;&gt;');
});

test('statement lists every row with running balance and the right totals', async () => {
  const { buildStatementHtml } = await load();
  const rows = [
    { date: '2026-11-10', ref: null, entryNo: 'JE-1', kind: 'opening', increase: 100000, decrease: 0, balance: 100000 },
    { date: '2026-11-11', ref: 'B-0001', entryNo: 'JE-2', kind: 'bill', increase: 80000, decrease: 0, balance: 180000 },
    { date: '2026-11-11', ref: 'B-0001', entryNo: 'JE-2', kind: 'payment', increase: 0, decrease: 30000, balance: 150000 },
    { date: '2026-11-12', ref: 'RV-0001', entryNo: 'JE-3', kind: 'payment', increase: 0, decrease: 20000, balance: 130000 }];
  const html = buildStatementHtml({ type: 'customer', party: { name: 'Ali Raza', phone: '0301', address: 'Goraya' }, business: biz,
    ledger: { rows, summary: { opening: 100000, totalBilled: 80000, totalPayments: 50000, balance: 130000 } } });
  for (const t of ['Customer statement: Ali Raza', 'B-0001', 'RV-0001', '1,300.00', 'Opening balance', 'Closing balance: Rs. 1,300.00', '10/11/2026', '12/11/2026']) assert.ok(html.includes(t), t);
  const sup = buildStatementHtml({ type: 'supplier', party: { name: 'Pepsi', phone: '', address: '' }, business: biz, ledger: { rows: [], summary: { opening: 0, totalBilled: 0, totalPayments: 0, balance: 0 } } });
  assert.ok(sup.includes('Supplier statement') && sup.includes('Balance payable'));
});

test('money formatting for screens and balance wording', async () => {
  const f = await import('../src/renderer/js/format.js');
  assert.equal(f.fmtRs(121500), 'Rs. 1,215.00'); assert.equal(f.fmtRs(-5), 'Rs. -0.05'); assert.equal(f.fmtRs(null), '\u2014'); assert.equal(f.fmtNum(100000000), '1,000,000.00');
  assert.equal(f.balanceWords(5000), 'Owes you Rs. 50.00'); assert.equal(f.balanceWords(-5000), 'Advance Rs. 50.00'); assert.equal(f.balanceWords(0), 'Nothing due');
  assert.equal(f.balanceWords(5000, 'supplier'), 'You owe Rs. 50.00');
});

test('old bills preserve legacy crate history while new bills only record empty bottles', async () => {
  const { buildReceiptHtml } = await load();
  const s = sale({ emptyMovements: [
    { itemType: 'bottle', action: 'given', quantity: 12 },
    { itemType: 'bottle', action: 'returned', quantity: 4 },
    { itemType: 'crate', action: 'given', quantity: 1 },
  ] });
  for (const width of ['58', '80', 'A4']) {
    const html = buildReceiptHtml({ sale: s, business: biz, width });
    for (const phrase of ['Empty bottles', 'given', 'returned', 'Legacy crates', '12', '4', '1']) assert.ok(html.includes(phrase), `${width}: ${phrase}`);
  }
});
