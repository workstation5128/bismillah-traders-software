'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { adminApp, cashierOn, acct, key } = require('./helpers');
const { mulDivRound } = require('../src/core/sale-returns');
const dates = require('../src/core/dates');

const COLA = { name: 'Cola', brand: 'Coca-Cola', category: 'Soft drinks', size: '500ml', openingPacks: 50, bottlesPerPack: 12, bottlesPerCarton: 48, bottlesPerCrate: 24, costPrice: '40', retailPrice: '45', wholesalePrice: '43', lowStockAlert: 60 };
async function setup() {
  const ctx = await adminApp(); const { call } = ctx;
  const cola = (await call('products.create', COLA)).data.id;                           // 600 bottles, cost Rs.40, retail Rs.45 (pack Rs.540)
  const ali = (await call('customers.create', { name: 'Ali Raza', phone: '0301-1111111' })).data.id;
  const ret = (saleId, items, extra = {}) => call('sales.return', { saleId, idempotencyKey: key(), reason: 'Damaged in transit', items, ...extra });
  return { ...ctx, cola, ali, ret };
}

test('partial return: stock back at cost, customer balance down, accounts and reports agree', async () => {
  const { call, app, cola, ali, ret } = await setup();
  const s = (await call('sales.create', { idempotencyKey: key(), billType: 'retail', customerId: ali, paymentMethod: 'credit', items: [{ productId: cola, unit: 'pack', qty: 2 }] })).data;
  assert.equal(s.total, 108000);
  const line = (await call('sales.get', { id: s.id })).data.items[0];
  assert.equal(line.returnedBottles, 0);
  const r = await ret(s.id, [{ saleItemId: line.saleItemId, qty: 1 }]);
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.data.returnNo, 'SR-0001'); assert.equal(r.data.net, 54000); assert.equal(r.data.refund, 0);
  assert.equal((await call('customers.get', { id: ali })).data.balance, 54000, 'owes Rs.540 less');
  assert.equal((await call('products.get', { id: cola })).data.product.stockQty, 600 - 24 + 12, 'one pack back on the shelf');
  assert.equal(acct(app.db, '4000').net, -54000, 'sales revenue reduced by the returned value');
  assert.equal(acct(app.db, '5000').net, 48000, 'cost of goods reduced by the returned cost');
  assert.equal((await call('system.integrityCheck')).data.ok, true);
  const today = dates.today(); const daily = (await call('reports.run', { id: 'dailySales', from: today, to: today })).data.rows[0];
  assert.equal(daily.net, 54000, 'daily sales report shows the net'); assert.equal(daily.cogs, 48000);
  assert.equal((await call('dashboard.summary', {})).data.metrics.sales, 54000, 'dashboard shows the net');
  const detail = (await call('sales.get', { id: s.id })).data; assert.equal(detail.items[0].returnedBottles, 12); assert.equal(detail.total, 108000, 'the original bill is never changed');
});

test('over-return, duplicate submit and cancel-after-return are refused correctly', async () => {
  const { call, cola, ali, ret } = await setup();
  const s = (await call('sales.create', { idempotencyKey: key(), billType: 'retail', customerId: ali, paymentMethod: 'credit', items: [{ productId: cola, unit: 'pack', qty: 2 }] })).data;
  const line = (await call('sales.get', { id: s.id })).data.items[0];
  const over = await ret(s.id, [{ saleItemId: line.saleItemId, qty: 3 }]); assert.match(over.error.message, /only 2 packs of Cola/);
  const k = key(); const a = await call('sales.return', { saleId: s.id, idempotencyKey: k, reason: 'Broken bottles', items: [{ saleItemId: line.saleItemId, qty: 1 }] });
  const b = await call('sales.return', { saleId: s.id, idempotencyKey: k, reason: 'Broken bottles', items: [{ saleItemId: line.saleItemId, qty: 1 }] });
  assert.equal(b.data.duplicate, true); assert.equal(b.data.returnNo, a.data.returnNo);
  assert.equal((await call('products.get', { id: cola })).data.product.stockQty, 600 - 24 + 12, 'the duplicate did not add stock twice');
  assert.match((await call('sales.cancel', { id: s.id, reason: 'Changed mind' })).error.message, /items already returned/);
  assert.match((await ret(s.id, [{ saleItemId: line.saleItemId, qty: 1 }], { reason: 'x' })).error.message, /Please write why/);
  assert.match((await ret(s.id, [{ saleItemId: 999999, qty: 1 }])).error.message, /not on this bill/);
  assert.match((await ret(s.id, [{ saleItemId: line.saleItemId, qty: 0 }])).error.message, /whole number/);
  const rest = await ret(s.id, [{ saleItemId: line.saleItemId, qty: 1 }]); assert.equal(rest.ok, true);
  assert.equal((await call('customers.get', { id: ali })).data.balance, 0, 'everything returned: nothing owed');
  assert.match((await ret(s.id, [{ saleItemId: line.saleItemId, qty: 1 }])).error.message, /can still be returned/);
});

test('walk-in with a discount: refund is cash and the discount is shared in proportion', async () => {
  const { call, app, cola, ret } = await setup();
  const s = (await call('sales.create', { idempotencyKey: key(), billType: 'retail', paymentMethod: 'cash', discount: '80', items: [{ productId: cola, unit: 'pack', qty: 2 }] })).data;
  assert.equal(s.total, 100000);
  const line = (await call('sales.get', { id: s.id })).data.items[0];
  const r = await ret(s.id, [{ saleItemId: line.saleItemId, qty: 1 }]);
  assert.equal(r.data.net, mulDivRound(54000, 100000, 108000)); assert.equal(r.data.net, 50000);
  assert.equal(r.data.refund, 50000, 'walk-in gets the money back in cash');
  assert.equal(acct(app.db, '1000').net, 100000 - 50000, 'cash in drawer: sale less refund');
  assert.equal(acct(app.db, '4200').net, 8000, 'discount not returned in full, only its share');
  assert.equal((await call('system.integrityCheck')).data.ok, true);
});

test('wholesale return reverses the wholesale revenue account; cashier cannot return goods', async () => {
  const { call, app, cola, ali, ret } = await setup();
  const w = (await call('sales.create', { idempotencyKey: key(), billType: 'wholesale', customerId: ali, paymentMethod: 'credit', items: [{ productId: cola, unit: 'carton', qty: 1 }] })).data;
  assert.equal(w.total, 206400);
  const line = (await call('sales.get', { id: w.id })).data.items[0];
  assert.equal((await ret(w.id, [{ saleItemId: line.saleItemId, qty: 1 }])).ok, true);
  assert.equal(acct(app.db, '4010').net, 0, 'wholesale sales fully reversed');
  const cashier = await cashierOn(app, call);
  assert.equal((await cashier('sales.return', { saleId: w.id, idempotencyKey: key(), reason: 'abc', items: [] })).error.code, 'FORBIDDEN');
});
