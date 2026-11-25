'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { adminApp, cashierOn, acct, key } = require('./helpers');
const J = require('../src/core/journal');
const dates = require('../src/core/dates');

const COLA = { name: 'Cola', brand: 'Coca-Cola', category: 'Soft drinks', size: '500ml', openingPacks: 50, bottlesPerPack: 12, bottlesPerCarton: 48, bottlesPerCrate: 24, costPrice: '40', retailPrice: '45', wholesalePrice: '43', lowStockAlert: 60 };
async function setup() {
  const ctx = await adminApp(); const { call } = ctx;
  const cola = (await call('products.create', COLA)).data.id;
  const mir = (await call('products.create', { ...COLA, name: 'Mirinda', brand: 'Pepsi', openingPacks: 4, costPrice: '38', retailPrice: '43', wholesalePrice: '41' })).data.id;
  const ali = (await call('customers.create', { name: 'Ali Raza', phone: '0301-1111111', openingBalance: '' })).data.id;
  const stock = async (id) => (await call('products.get', { id })).data.product.stockQty;
  const bill = (extra = {}) => call('sales.create', { idempotencyKey: key(), billType: 'retail', paymentMethod: 'cash', items: [{ productId: cola, unit: 'pack', qty: 2 }, { productId: cola, unit: 'piece', qty: 3 }], ...extra });
  return { ...ctx, cola, mir, ali, stock, bill, bal: async (id) => (await call('customers.get', { id })).data.balance };
}
const inventoryMatchesStock = (db) => {
  const stockValue = db.get('SELECT COALESCE(SUM(stock_qty * cost_price),0) v FROM products').v;
  return { ledger: acct(db, '1200').net, stockValue };
};

test('retail cash bill to walk-in: exact totals, stock, invoice number and accounts', async () => {
  const { call, app, bill, stock, cola } = await setup();
  const r = await bill();
  assert.equal(r.ok, true, JSON.stringify(r)); const s = r.data;
  assert.equal(s.invoiceNo, 'B-0001'); assert.equal(s.billType, 'retail'); assert.equal(s.customer.isWalkIn, true);
  assert.equal(s.subtotal, 121500, '2 packs x Rs.540 + 3 bottles x Rs.45'); assert.equal(s.total, 121500); assert.equal(s.paid, 121500); assert.equal(s.remaining, 0);
  assert.deepEqual(s.items.map((i) => [i.unit, i.unitQty, i.unitPrice, i.bottles, i.lineTotal]), [['pack', 2, 54000, 24, 108000], ['piece', 3, 4500, 3, 13500]]);
  assert.equal(await stock(cola), 573);
  assert.equal(s.cogs, 27 * 4000); assert.equal(s.grossProfit, 121500 - 108000);
  assert.equal(acct(app.db, '1000').net, 121500); assert.equal(acct(app.db, '4000').net, -121500);
  assert.equal(acct(app.db, '5000').net, 108000); assert.equal(acct(app.db, '1100').net, 0, 'walk-in never touches customer receivables');
  const mvs = (await call('products.get', { id: cola })).data.movements.slice(0, 2);
  assert.deepEqual(mvs.map((m) => [m.type, m.change]), [['sale', -3], ['sale', -24]], 'one movement per bill line, in bottles'); assert.match(mvs[0].note, /B-0001/);
  const { ledger, stockValue } = inventoryMatchesStock(app.db); assert.equal(ledger, stockValue, 'Inventory account equals stock value');
  assert.equal((await call('system.integrityCheck')).data.ok, true);
});

test('wholesale bill loads wholesaler prices', async () => {
  const { bill } = await setup();
  const s = (await bill({ billType: 'wholesale', items: [{ productId: 1, unit: 'carton', qty: 2 }] })).data;
  assert.equal(s.items[0].unitPrice, 43 * 48 * 100); assert.equal(s.total, 2 * 43 * 48 * 100); assert.equal(s.billType, 'wholesale');
});

test('udhaar and partial payment: customer balance, receipt balances, ledger rows', async () => {
  const { call, bill, ali, bal, app } = await setup();
  const credit = (await bill({ customerId: ali, paymentMethod: 'credit' })).data;
  assert.equal(credit.paid, 0); assert.equal(credit.remaining, 121500); assert.equal(credit.prevBalance, 0); assert.equal(credit.newBalance, 121500); assert.equal(await bal(ali), 121500);
  const part = (await bill({ customerId: ali, paymentMethod: 'cash', paid: '500', items: [{ productId: 1, unit: 'pack', qty: 1 }] })).data;
  assert.equal(part.total, 54000); assert.equal(part.paid, 50000); assert.equal(part.remaining, 4000);
  assert.equal(part.prevBalance, 121500); assert.equal(part.newBalance, 125500); assert.equal(await bal(ali), 125500);
  const bank = (await bill({ customerId: ali, paymentMethod: 'bank', paymentRef: 'TXN9', items: [{ productId: 1, unit: 'piece', qty: 10 }] })).data;
  assert.equal(bank.remaining, 0); assert.equal(await bal(ali), 125500); assert.equal(acct(app.db, '1010').net, 45000);
  const l = (await call('customers.ledger', { id: ali })).data.ledger;
  assert.deepEqual(l.rows.map((r) => [r.ref, r.kind, r.increase, r.decrease]),
    [['B-0001', 'bill', 121500, 0], ['B-0002', 'bill', 54000, 0], ['B-0002', 'payment', 0, 50000], ['B-0003', 'bill', 45000, 0], ['B-0003', 'payment', 0, 45000]]);
  assert.equal(l.summary.balance, 125500); assert.equal(l.summary.totalBilled, 220500); assert.equal(l.summary.totalPayments, 95000);
  assert.equal(inventoryMatchesStock(app.db).ledger, inventoryMatchesStock(app.db).stockValue);
});

test('walk-in must pay in full; payment rules', async () => {
  const { bill, ali } = await setup();
  assert.match((await bill({ paymentMethod: 'credit' })).error.message, /Walk-in customers must pay the full amount/);
  assert.match((await bill({ paid: '100' })).error.message, /Walk-in customers must pay the full amount/);
  assert.match((await bill({ customerId: ali, paid: '99999' })).error.message, /more than the bill total/);
  assert.match((await bill({ paid: '-1' })).error.message, /cannot be negative/);
  assert.match((await bill({ paid: 'abc' })).error.message, /not a valid amount/);
  assert.match((await bill({ paymentMethod: 'barter' })).error.message, /how the customer is paying/);
  assert.match((await bill({ billType: 'mixed' })).error.message, /Retail or Wholesale/);
  assert.equal((await bill({ customerId: ali, paymentMethod: 'cash', paid: '0' })).data.paymentMethod, 'credit', 'nothing received = udhaar');
});

test('pressing Save twice makes ONE bill: stock, accounts and invoice number used once', async () => {
  const { call, app, bill, stock, cola } = await setup();
  const k = key();
  const first = await bill({ idempotencyKey: k }); const second = await bill({ idempotencyKey: k });
  assert.equal(first.data.duplicate, false); assert.equal(second.data.duplicate, true); assert.equal(second.data.id, first.data.id);
  assert.equal(app.db.get('SELECT COUNT(*) n FROM sales').n, 1); assert.equal(await stock(cola), 573); assert.equal(acct(app.db, '1000').net, 121500);
  assert.equal((await bill()).data.invoiceNo, 'B-0002', 'no number was burned by the duplicate');
  assert.match((await call('sales.create', { idempotencyKey: 'x', billType: 'retail', paymentMethod: 'cash', items: [] })).error.message, /Missing bill id/);
});

test('not enough stock: whole bill is refused, nothing is saved, no invoice number used', async () => {
  const { call, app, bill, stock, cola, mir } = await setup();
  const r = await bill({ items: [{ productId: cola, unit: 'pack', qty: 1 }, { productId: mir, unit: 'pack', qty: 5 }] });   // Mirinda has only 4 packs
  assert.equal(r.ok, false); assert.match(r.error.message, /Not enough stock for Mirinda \(Pepsi\) 500ml: 48 in stock, 60 needed/);
  assert.equal(app.db.get('SELECT COUNT(*) n FROM sales').n, 0); assert.equal(app.db.get('SELECT COUNT(*) n FROM sale_items').n, 0);
  assert.equal(await stock(cola), 600, 'the Cola line that came first was rolled back too');
  assert.equal(acct(app.db, '1000').net, 0);
  assert.equal((await bill()).data.invoiceNo, 'B-0001');
  const same = await bill({ items: [{ productId: cola, unit: 'crate', qty: 20 }, { productId: cola, unit: 'crate', qty: 20 }] });   // 960 bottles of a 573 stock, split over two lines
  assert.equal(same.ok, false); assert.equal(await stock(cola), 573);
  assert.ok(call);
});

test('line validation: units, quantities, inactive and unknown products', async () => {
  const { call, bill, cola, mir } = await setup();
  const one = (it) => bill({ items: [it] });
  assert.match((await one({ productId: 999, unit: 'piece', qty: 1 })).error.message, /product not found/);
  assert.match((await one({ productId: cola, unit: 'barrel', qty: 1 })).error.message, /choose a unit/);
  const noCarton = (await call('products.create', { ...COLA, name: 'Water', bottlesPerCarton: '', bottlesPerCrate: '' })).data.id;
  assert.match((await one({ productId: noCarton, unit: 'carton', qty: 1 })).error.message, /no carton size set/);
  for (const q of [0, -2, 1.5, 'x', 1000001]) assert.match((await one({ productId: cola, unit: 'piece', qty: q })).error.message, /quantity must be a whole number/);
  assert.equal((await one({ productId: cola, unit: 'piece', qty: '4' })).ok, true, 'typed quantities are accepted');
  await call('products.setActive', { id: mir, active: false });
  assert.match((await one({ productId: mir, unit: 'piece', qty: 1 })).error.message, /inactive and cannot be sold/);
  assert.match((await bill({ items: [] })).error.message, /at least one product/);
});

test('up to 100 lines in one bill; 101 is refused', async () => {
  const { call, app, bill } = await setup();
  const ids = [];
  for (let i = 1; i <= 101; i++) ids.push((await call('products.create', { ...COLA, name: `Item ${i}`, brand: '', size: '', openingPacks: 5, bottlesPerPack: 6, bottlesPerCarton: '', bottlesPerCrate: '', costPrice: '10', retailPrice: '12.50', wholesalePrice: '12' })).data.id);
  const t0 = Date.now();
  const r = await bill({ items: ids.slice(0, 100).map((id) => ({ productId: id, unit: 'pack', qty: 1 })) });
  assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.data.items.length, 100);
  assert.equal(r.data.total, 100 * 6 * 1250); assert.equal(app.db.get('SELECT COUNT(*) n FROM sale_items').n, 100);
  assert.ok(Date.now() - t0 < 5000, 'a 100-line bill saves quickly');
  const over = await bill({ items: ids.map((id) => ({ productId: id, unit: 'piece', qty: 1 })) });
  assert.match(over.error.message, /at most 100 product lines/);
  assert.equal(app.db.get('SELECT COUNT(*) n FROM sales').n, 1);
  assert.throws(() => app.db.run(`INSERT INTO sale_items(sale_id,line_no,product_id,product_name,unit,unit_qty,unit_size,bottles,unit_price,line_total,cost_per_bottle,line_cost) VALUES (1,101,1,'x','piece',1,1,1,1,1,0,0)`), /CHECK|constraint/i);
  assert.equal((await call('system.integrityCheck')).data.ok, true);
});

test('prices come from the database; only authorised users may change them', async () => {
  const { call, app, bill, cola } = await setup();
  const cashier = await cashierOn(app, call);
  const sameAsList = await cashier('sales.create', { idempotencyKey: key(), billType: 'retail', paymentMethod: 'cash', items: [{ productId: cola, unit: 'pack', qty: 1, unitPrice: '540' }] });
  assert.equal(sameAsList.ok, true, 'sending the listed price is fine');
  const cheat = await cashier('sales.create', { idempotencyKey: key(), billType: 'retail', paymentMethod: 'cash', items: [{ productId: cola, unit: 'pack', qty: 1, unitPrice: '1' }] });
  assert.match(cheat.error.message, /not allowed to change the price/);
  const adminDeal = await bill({ items: [{ productId: cola, unit: 'pack', qty: 2, unitPrice: '530.50' }] });
  assert.equal(adminDeal.data.items[0].unitPrice, 53050); assert.equal(adminDeal.data.total, 106100);
  assert.equal(adminDeal.data.cogs, 24 * 4000, 'cost of goods is unaffected by the discount price');
  assert.equal(sameAsList.data.cogs, undefined, 'cashier never sees cost or profit on a bill');
});

test('discount: reduces the total, is its own account line, and cannot exceed the bill', async () => {
  const { bill, app, ali, bal } = await setup();
  const s = (await bill({ customerId: ali, paymentMethod: 'cash', paid: '1000', discount: '215' })).data;
  assert.equal(s.subtotal, 121500); assert.equal(s.discount, 21500); assert.equal(s.total, 100000); assert.equal(s.paid, 100000); assert.equal(s.remaining, 0);
  assert.equal(acct(app.db, '4000').net, -121500, 'sales are recorded gross'); assert.equal(acct(app.db, '4200').net, 21500, 'discount recorded separately');
  assert.equal(acct(app.db, '4000').net + acct(app.db, '4200').net, -100000, 'net sales = sales - discount');
  assert.equal(await bal(ali), 0);
  assert.match((await bill({ discount: '9999' })).error.message, /Discount cannot be more than the bill amount/);
  assert.match((await bill({ discount: '1215' })).error.message, /total must be more than zero|Discount cannot/);
  assert.match((await bill({ discount: '-3' })).error.message, /cannot be negative/);
});

test('cancel a bill: stock returns, accounts and customer debt reverse exactly, only once', async () => {
  const { call, app, bill, stock, cola, ali, bal } = await setup();
  const s = (await bill({ customerId: ali, paymentMethod: 'cash', paid: '400' })).data;
  assert.equal(await bal(ali), 121500 - 40000); assert.equal(await stock(cola), 573);
  assert.match((await call('sales.cancel', { id: s.id, reason: '' })).error.message, /reason/);
  const c = await call('sales.cancel', { id: s.id, reason: 'Customer returned everything' });
  assert.equal(c.ok, true); assert.equal(c.data.status, 'cancelled'); assert.equal(c.data.cancelReason, 'Customer returned everything');
  assert.equal(await stock(cola), 600); assert.equal(await bal(ali), 0);
  for (const code of ['1000', '1100', '4000', '5000']) assert.equal(acct(app.db, code).d, acct(app.db, code).c, code + ' nets to zero after the reversal');
  assert.match((await call('sales.cancel', { id: s.id, reason: 'again' })).error.message, /already been cancelled/);
  const mv = (await call('products.get', { id: cola })).data.movements.map((m) => m.type); assert.deepEqual(mv.slice(0, 4), ['sale_return', 'sale_return', 'sale', 'sale'], 'each bill line returns to stock');
  const l = (await call('customers.ledger', { id: ali })).data.ledger;
  assert.deepEqual(l.rows.map((r) => r.kind), ['bill', 'payment', 'return', 'refund']); assert.equal(l.summary.balance, 0);
  assert.equal((await call('system.integrityCheck')).data.ok, true);
  assert.equal((await bill()).data.invoiceNo, 'B-0002', 'a cancelled bill keeps its number; the next bill continues');
  assert.equal(inventoryMatchesStock(app.db).ledger, inventoryMatchesStock(app.db).stockValue);
});

test('cancelling after the customer paid the debt leaves them with a credit, never erases debt', async () => {
  const { call, bill, ali, bal } = await setup();
  const s = (await bill({ customerId: ali, paymentMethod: 'credit' })).data;
  await call('customers.receivePayment', { id: ali, amount: '1215', method: 'cash', idempotencyKey: key() });
  assert.equal(await bal(ali), 0);
  await call('sales.cancel', { id: s.id, reason: 'Wrong customer' });
  assert.equal(await bal(ali), -121500, 'the payment they made is now an advance the shop owes them');
});

test('bills are permanent records: no editing, no deleting, only cancel; cashier cannot cancel', async () => {
  const { call, app, bill } = await setup();
  const s = (await bill()).data;
  assert.throws(() => app.db.run('UPDATE sales SET total = 1 WHERE id = ?', s.id), /cannot be edited/);
  assert.throws(() => app.db.run('UPDATE sales SET customer_id = 1, paid = 1 WHERE id = ?', s.id), /cannot be edited|constraint/i);
  assert.throws(() => app.db.run('DELETE FROM sales'), /cannot be deleted/);
  assert.throws(() => app.db.run('UPDATE sale_items SET unit_qty = 9'), /cannot be edited/);
  assert.throws(() => app.db.run('DELETE FROM sale_items'), /cannot be deleted/);
  const cashier = await cashierOn(app, call);
  assert.equal((await cashier('sales.cancel', { id: s.id, reason: 'I want to' })).error.code, 'FORBIDDEN');
  assert.equal((await cashier('sales.get', { id: s.id })).ok, true, 'cashier can reprint');
  await call('sales.cancel', { id: s.id, reason: 'Test cancel' });
  assert.throws(() => app.db.run(`UPDATE sales SET status = 'posted' WHERE id = ?`, s.id), /cannot be edited/);
});

test('old bills keep their product names and prices after the product changes', async () => {
  const { call, bill, cola } = await setup();
  const s = (await bill()).data;
  await call('products.update', { id: cola, ...COLA, name: 'Cola Classic', retailPrice: '60' });
  const again = (await call('sales.get', { id: s.id })).data;
  assert.equal(again.items[0].name, 'Cola (Coca-Cola) 500ml'); assert.equal(again.items[0].unitPrice, 54000); assert.equal(again.total, 121500);
});

test('bill list: search by invoice, customer or phone; date filter; totals ignore cancelled', async () => {
  const { call, bill, ali } = await setup();
  const a = (await bill()).data; await bill({ customerId: ali, paymentMethod: 'credit' }); const c = (await bill({ items: [{ productId: 1, unit: 'piece', qty: 1 }] })).data;
  await call('sales.cancel', { id: c.id, reason: 'Duplicate bill' });
  const all = (await call('sales.list', {})).data; assert.equal(all.count, 3); assert.equal(all.postedTotal, 121500 * 2);
  assert.deepEqual(all.rows.map((r) => r.invoiceNo), ['B-0003', 'B-0002', 'B-0001']);
  assert.deepEqual((await call('sales.list', { search: 'raza' })).data.rows.map((r) => r.invoiceNo), ['B-0002']);
  assert.deepEqual((await call('sales.list', { search: '0301-111' })).data.rows.map((r) => r.invoiceNo), ['B-0002']);
  assert.deepEqual((await call('sales.list', { search: 'B-0001' })).data.rows.map((r) => r.invoiceNo), [a.invoiceNo]);
  assert.equal((await call('sales.list', { status: 'cancelled' })).data.count, 1);
  assert.equal((await call('sales.list', { from: '2000-01-01', to: '2000-12-31' })).data.count, 0);
  assert.equal((await call('sales.list', { customerId: ali })).data.count, 1);
});

test('dashboard shows real figures for the chosen day or month, ignoring cancelled bills', async () => {
  const { call, bill, ali } = await setup();
  await bill();                                                                           // 1215.00 cash, walk-in
  const b = (await bill({ customerId: ali, paymentMethod: 'cash', paid: '300' })).data;  // 1215.00, 300 cash, 915 udhaar
  const dead = (await bill({ items: [{ productId: 1, unit: 'piece', qty: 2 }] })).data; await call('sales.cancel', { id: dead.id, reason: 'Test' });
  await call('customers.receivePayment', { id: ali, amount: '100', method: 'cash', idempotencyKey: key() });
  const day = (await call('dashboard.summary', { mode: 'day', value: dates.today() })).data;
  assert.equal(day.metrics.sales, 243000); assert.equal(day.metrics.bills, 2); assert.equal(day.metrics.udhaar, 91500);
  assert.equal(day.metrics.cashReceived, 121500 + 30000 + 10000, 'cash from bills and receipts');
  assert.equal(day.metrics.customerOutstanding, 91500 - 10000);
  assert.deepEqual(day.recentBills.map((r) => r.invoiceNo), ['B-0003', 'B-0002', 'B-0001']);
  assert.equal(day.recentBills[0].status, 'cancelled');
  assert.equal((await call('dashboard.summary', { mode: 'month', value: dates.today().slice(0, 7) })).data.metrics.sales, 243000);
  const other = (await call('dashboard.summary', { mode: 'day', value: '2000-01-01' })).data;
  assert.equal(other.metrics.sales, 0); assert.equal(other.metrics.bills, 0); assert.equal(other.metrics.cashReceived, 0);
  assert.equal(other.metrics.customerOutstanding, 91500 - 10000, 'outstanding is "now", not per period');
  assert.ok(b);
});

test('every bill leaves the books balanced and stock equal to its movements (many random operations)', async () => {
  const { call, app, bill, cola, mir, ali } = await setup();
  const units = ['piece', 'pack', 'carton']; let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (const id of [cola, mir]) await call('products.adjust', { productId: id, mode: 'add', qty: 3000, unit: 'pack', note: 'Plenty of stock for the test' });
  const made = [];
  for (let i = 0; i < 60; i++) {
    const withCustomer = rnd(2) === 1;
    const method = withCustomer ? ['cash', 'credit', 'bank'][rnd(3)] : ['cash', 'bank'][rnd(2)];
    const r = await bill({ billType: rnd(2) ? 'wholesale' : 'retail', customerId: withCustomer ? ali : undefined, paymentMethod: method, paid: withCustomer && method === 'cash' && rnd(3) === 0 ? '10' : undefined,
      discount: rnd(4) === 0 ? '5' : undefined, items: [{ productId: rnd(2) ? cola : mir, unit: units[rnd(3)], qty: 1 + rnd(2) }] });
    assert.equal(r.ok, true, JSON.stringify(r.error)); made.push(r.data.id);
  }
  for (const id of made.filter((_, i) => i % 5 === 0)) await call('sales.cancel', { id, reason: 'Random cancel' });
  await call('products.adjust', { productId: cola, mode: 'damage', qty: 2, unit: 'piece', note: 'Broken bottles' });
  const chk = (await call('system.integrityCheck')).data;
  assert.equal(chk.ok, true, JSON.stringify(chk)); assert.equal(chk.totalDebit, chk.totalCredit);
  const tb = J.trialBalance(app.db); assert.equal(tb.reduce((s, r) => s + r.debit - r.credit, 0), 0);
  const { ledger, stockValue } = inventoryMatchesStock(app.db); assert.equal(ledger, stockValue, 'Inventory account == stock x cost after 60 bills, cancels and damage');
  assert.equal((await call('customers.get', { id: ali })).data.balance, J.partyBalance(app.db, 'customer', ali));
  assert.equal(made.length, 60);
});
