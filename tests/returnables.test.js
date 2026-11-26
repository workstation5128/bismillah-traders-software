'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { adminApp, cashierOn, key } = require('./helpers');

test('empty-bottle movements maintain customer balances and immutable history; crate tracking is disabled', async (t) => {
  const { app, call } = await adminApp(); t.after(() => app.close());
  const made = await call('customers.create', { name: 'Test Retailer', phone: '03001234567' });
  assert.equal(made.ok, true);
  const id = made.data.id;
  let r = await call('returnables.record', { customerId: id, itemType: 'bottle', action: 'given', quantity: 24, date: '2026-11-26' });
  assert.equal(r.ok, true); assert.equal(r.data.balance, 24);
  r = await call('returnables.record', { customerId: id, itemType: 'bottle', action: 'returned', quantity: 10, date: '2026-11-26' });
  assert.equal(r.ok, true); assert.equal(r.data.balance, 14);
  r = await call('returnables.record', { customerId: id, itemType: 'crate', action: 'given', quantity: 3, date: '2026-11-26' });
  assert.equal(r.ok, false); assert.match(r.error.message, /Crate tracking has been removed/);
  const list = await call('returnables.list', {});
  assert.equal(list.data.customers[0].bottleBalance, 14);
  assert.equal(Object.hasOwn(list.data.customers[0], 'crateBalance'), false);
  assert.equal(list.data.summary.find(x => x.itemType === 'bottle').customerOutstanding, 14);
  assert.equal(list.data.movements.length, 2);
  const db = app.db;
  assert.throws(() => db.run('DELETE FROM returnable_movements WHERE id=1'), /cannot be deleted/);
});

test('returnable movements reject fractional or invalid quantities', async (t) => {
  const { app, call } = await adminApp(); t.after(() => app.close());
  const made = await call('customers.create', { name: 'Test Retailer' });
  const r = await call('returnables.record', { customerId: made.data.id, itemType: 'bottle', action: 'given', quantity: 1.5, date: '2026-11-26' });
  assert.equal(r.ok, false);
});

test('sale can record empty bottles on its bill and cancellation reverses the balance; crate inputs are ignored', async (t) => {
  const { app, call } = await adminApp(); t.after(() => app.close());
  const customer = (await call('customers.create', { name: 'Retailer Two' })).data.id;
  const product = (await call('products.create', { name: 'Cola', brand: 'BT', size: '500ml', openingPacks: 2, bottlesPerPack: 12, costPrice: '30', retailPrice: '40', wholesalePrice: '38' })).data.id;
  const sale = await call('sales.create', { idempotencyKey: 'empties-sale-001', customerId: customer, billType: 'retail', paymentMethod: 'cash', items: [{ productId: product, unit: 'pack', qty: 1 }], emptyBottlesGiven: 12, emptyBottlesReturned: 4, emptyCratesGiven: 1 });
  assert.equal(sale.ok, true, JSON.stringify(sale));
  assert.deepEqual(sale.data.emptyMovements.map(x => [x.itemType, x.action, x.quantity]), [['bottle','given',12],['bottle','returned',4]]);
  const listing = await call('returnables.list', { customerId: customer });
  assert.equal(listing.data.customers[0].bottleBalance, 8); assert.equal(Object.hasOwn(listing.data.customers[0], 'crateBalance'), false);
  const cancelled = await call('sales.cancel', { id: sale.data.id, reason: 'Test cancellation' });
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  const after = await call('returnables.list', { customerId: customer });
  assert.equal(after.data.customers[0].bottleBalance, 0);
  assert.equal(app.db.get('SELECT COUNT(*) n FROM returnable_movements WHERE reversal_of IS NOT NULL').n, 2);
});


test('cashier cannot record empty-container movements without the dedicated permission', async (t) => {
  const { app, call } = await adminApp(); t.after(() => app.close());
  const customer = (await call('customers.create', { name: 'Permission Customer' })).data.id;
  const product = (await call('products.create', { name: 'Juice', brand: 'BT', size: '250ml', openingPacks: 2, bottlesPerPack: 12, costPrice: '20', retailPrice: '30', wholesalePrice: '28' })).data.id;
  const cashier = await cashierOn(app, call);
  const r = await cashier('sales.create', { idempotencyKey: key(), customerId: customer, billType: 'retail', paymentMethod: 'cash', items: [{ productId: product, unit: 'pack', qty: 1 }], emptyBottlesGiven: 12 });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'FORBIDDEN');
  assert.equal(app.db.get('SELECT COUNT(*) n FROM sales').n, 0);
});
