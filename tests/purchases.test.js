'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { adminApp, cashierOn, acct, key } = require('./helpers');
const J = require('../src/core/journal');

const COLA = { name: 'Cola', brand: 'Coca-Cola', category: 'Soft drinks', size: '500ml', openingPacks: 10, bottlesPerPack: 12, bottlesPerCarton: 48, bottlesPerCrate: 24, costPrice: '40', retailPrice: '45', wholesalePrice: '43', lowStockAlert: 60 };
async function setup() {
  const ctx = await adminApp(); const { call } = ctx;
  const cola = (await call('products.create', COLA)).data.id;                                  // 120 bottles @ Rs.40
  const pepsi = (await call('suppliers.create', { name: 'Pepsi Distributor', phone: '042-1112233', openingBalance: '' })).data.id;
  const stock = async (id) => (await call('products.get', { id })).data.product.stockQty;
  const cost = async (id) => (await call('products.get', { id })).data.product.costPrice;
  const buy = (extra = {}) => call('purchases.create', { idempotencyKey: key(), supplierId: pepsi, supplierInvoiceNo: 'INV-77', items: [{ productId: cola, unit: 'pack', qty: 5, costPerBottle: '40' }], paymentMethod: 'credit', ...extra });
  const owed = async () => (await call('suppliers.get', { id: pepsi })).data.balance;
  const inv = (db) => ({ ledger: acct(db, '1200').net, value: db.get('SELECT COALESCE(SUM(stock_qty*cost_price),0) v FROM products').v });
  return { ...ctx, cola, pepsi, stock, cost, buy, owed, inv };
}

test('purchase on credit: stock up, supplier payable up, accounts balanced', async () => {
  const { call, app, buy, stock, cola, owed, inv } = await setup();
  const r = await buy(); assert.equal(r.ok, true, JSON.stringify(r)); const p = r.data;
  assert.equal(p.purchaseNo, 'P-0001'); assert.equal(p.subtotal, 5 * 12 * 4000); assert.equal(p.remaining, 240000); assert.equal(p.paymentMethod, 'credit'); assert.equal(p.supplierInvoiceNo, 'INV-77');
  assert.equal(await stock(cola), 180); assert.equal(await owed(), 240000);
  const mv = (await call('products.get', { id: cola })).data.movements[0]; assert.deepEqual([mv.type, mv.change], ['purchase', 60]); assert.match(mv.note, /P-0001/);
  assert.equal(acct(app.db, '2000').net, -240000); assert.equal(inv(app.db).ledger, inv(app.db).value);
  const l = (await call('suppliers.ledger', { id: 1 })).data.ledger; assert.deepEqual(l.rows.map((x) => [x.ref, x.kind, x.increase]), [['P-0001', 'bill', 240000]]);
  assert.equal((await call('system.integrityCheck')).data.ok, true);
});

test('partial and full payment with the purchase, by cash or bank', async () => {
  const { call, app, buy, owed } = await setup();
  const a = (await buy({ paymentMethod: 'cash', paid: '1000' })).data; assert.equal(a.paid, 100000); assert.equal(a.remaining, 140000); assert.equal(await owed(), 140000); assert.equal(acct(app.db, '1000').net, -100000);
  const b = (await buy({ paymentMethod: 'bank', paymentRef: 'CHQ-9' })).data; assert.equal(b.paid, 240000); assert.equal(b.remaining, 0); assert.equal(await owed(), 140000); assert.equal(acct(app.db, '1010').net, -240000);
  const l = (await call('suppliers.ledger', { id: 1 })).data.ledger.summary; assert.equal(l.totalBilled, 480000); assert.equal(l.totalPayments, 340000); assert.equal(l.balance, 140000);
  assert.equal((await buy({ paymentMethod: 'cash', paid: '0' })).data.paymentMethod, 'credit');
});

test('new cost price: product follows the latest purchase and the difference is a visible revaluation', async () => {
  const { call, app, buy, cola, cost, stock, inv } = await setup();                  // 120 bottles @ Rs.40 = Rs.4,800
  await buy({ items: [{ productId: cola, unit: 'pack', qty: 5, costPerBottle: '42' }] });   // +60 @ Rs.42
  assert.equal(await cost(cola), 4200); assert.equal(await stock(cola), 180);
  assert.equal(inv(app.db).ledger, 180 * 4200, 'Inventory account equals stock x cost');
  assert.equal(acct(app.db, '5210').net, -(120 * 200), 'the 120 bottles already in the shop gained Rs.2 each: shown as a revaluation');
  const hist = (await call('products.get', { id: cola })).data.priceHistory; assert.equal(hist.length, 2); assert.equal(hist[0].costPrice, 4200);
  await buy({ items: [{ productId: cola, unit: 'pack', qty: 1, costPerBottle: '39' }] });   // cheaper again
  assert.equal(await cost(cola), 3900); assert.equal(inv(app.db).ledger, inv(app.db).value);
  const off = await buy({ updateCost: false, items: [{ productId: cola, unit: 'pack', qty: 1, costPerBottle: '50' }] });
  assert.equal(off.ok, true); assert.equal(await cost(cola), 3900, 'cost price left alone when asked'); assert.equal(inv(app.db).ledger, inv(app.db).value, 'still consistent: the difference is revalued');
  assert.equal((await call('system.integrityCheck')).data.ok, true);
});

test('editing a product cost also revalues stock in the open', async () => {
  const { call, app, cola, inv } = await setup();
  await call('products.update', { id: cola, ...COLA, costPrice: '45' });
  assert.equal(inv(app.db).ledger, 120 * 4500); assert.equal(acct(app.db, '5210').net, -(120 * 500));
  await call('products.update', { id: cola, ...COLA, costPrice: '45', name: 'Cola Classic' });      // no cost change: nothing new posted
  assert.equal(app.db.get(`SELECT COUNT(*) n FROM journal_entries WHERE source_type = 'revaluation'`).n, 1);
});

test('duplicate Save makes one purchase; failures leave nothing behind', async () => {
  const { call, app, buy, stock, cola, pepsi } = await setup();
  const k = key(); const a = await buy({ idempotencyKey: k }); const b = await buy({ idempotencyKey: k });
  assert.equal(b.data.duplicate, true); assert.equal(b.data.id, a.data.id); assert.equal(await stock(cola), 180); assert.equal(app.db.get('SELECT COUNT(*) n FROM purchases').n, 1);
  const bad = async (extra, re) => { const r = await buy(extra); assert.equal(r.ok, false, JSON.stringify(extra)); assert.match(r.error.message, re); };
  await bad({ supplierId: 999 }, /Choose a supplier/); await bad({ items: [] }, /at least one product/);
  await bad({ items: [{ productId: cola, unit: 'pack', qty: 0, costPerBottle: '40' }] }, /whole number/);
  await bad({ items: [{ productId: cola, unit: 'pack', qty: 1, costPerBottle: '0' }] }, /more than zero/);
  await bad({ items: [{ productId: cola, unit: 'pack', qty: 1, costPerBottle: 'x' }] }, /not a valid amount/);
  await bad({ items: [{ productId: cola, unit: 'barrel', qty: 1, costPerBottle: '40' }] }, /choose a unit/);
  await bad({ paid: '999999', paymentMethod: 'cash' }, /more than the total/);
  await bad({ date: '2999-01-01' }, /cannot be in the future/); await bad({ date: 'yesterday' }, /Date is not valid/);
  await bad({ items: [{ productId: cola, unit: 'pack', qty: 1, costPerBottle: '40' }, { productId: cola, unit: 'piece', qty: 1, costPerBottle: '41' }] }, /twice with different costs/);
  assert.equal(app.db.get('SELECT COUNT(*) n FROM purchases').n, 1); assert.equal(await stock(cola), 180);
  assert.equal((await buy()).data.purchaseNo, 'P-0002', 'no number burned by failures');
  await call('suppliers.setActive', { id: pepsi, active: false }); await bad({}, /is disabled/);
});

test('purchase return: stock down at current cost, supplier balance down, refund optional', async () => {
  const { call, app, buy, stock, cola, pepsi, owed, inv } = await setup();
  await buy();                                                              // 180 bottles, owe Rs.2,400
  const r = await call('purchases.return', { idempotencyKey: key(), supplierId: pepsi, items: [{ productId: cola, unit: 'pack', qty: 2, costPerBottle: '999' }], paymentMethod: 'credit', supplierInvoiceNo: 'CN-1' });
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.data.purchaseNo, 'PR-0001'); assert.equal(r.data.kind, 'return'); assert.equal(r.data.subtotal, 24 * 4000, 'valued at the product cost, not at a typed price');
  assert.equal(await stock(cola), 156); assert.equal(await owed(), 240000 - 96000); assert.equal(inv(app.db).ledger, inv(app.db).value);
  const refund = await call('purchases.return', { idempotencyKey: key(), supplierId: pepsi, items: [{ productId: cola, unit: 'piece', qty: 10 }], paymentMethod: 'cash' });
  assert.equal(refund.data.paid, 40000); assert.equal(await owed(), 144000, 'cash refund does not change what we owe'); assert.equal(acct(app.db, '1000').net, 40000);
  const tooMany = await call('purchases.return', { idempotencyKey: key(), supplierId: pepsi, items: [{ productId: cola, unit: 'crate', qty: 99 }] });
  assert.match(tooMany.error.message, /Not enough stock.*to return/);
  assert.match((await call('purchases.cancel', { id: r.data.id, reason: 'undo please' })).error.message, /cannot be cancelled/);
  const l = (await call('suppliers.ledger', { id: pepsi })).data.ledger.summary; assert.equal(l.totalBilled, 240000 - 96000 - 40000);
  assert.equal((await call('system.integrityCheck')).data.ok, true);
});

test('cancelling a purchase reverses stock, payable and accounts - unless the goods were already sold', async () => {
  const { call, app, buy, stock, cola, owed, inv } = await setup();
  const p = (await buy({ paymentMethod: 'cash', paid: '500' })).data; assert.equal(await stock(cola), 180);
  assert.match((await call('purchases.cancel', { id: p.id, reason: '' })).error.message, /reason/);
  const c = await call('purchases.cancel', { id: p.id, reason: 'Entered twice by mistake' }); assert.equal(c.ok, true); assert.equal(c.data.status, 'cancelled');
  assert.equal(await stock(cola), 120); assert.equal(await owed(), 0); assert.equal(acct(app.db, '1000').net, 0); assert.equal(inv(app.db).ledger, inv(app.db).value);
  assert.match((await call('purchases.cancel', { id: p.id, reason: 'again please' })).error.message, /already been cancelled/);
  const p2 = (await buy({ items: [{ productId: cola, unit: 'pack', qty: 5, costPerBottle: '44' }] })).data;     // new cost 44
  await call('sales.create', { idempotencyKey: key(), billType: 'retail', paymentMethod: 'cash', items: [{ productId: cola, unit: 'pack', qty: 12 }] });   // sells 144 of 180
  const refused = await call('purchases.cancel', { id: p2.id, reason: 'Wrong supplier' }); assert.match(refused.error.message, /already been sold.*purchase return/);
  assert.equal(inv(app.db).ledger, inv(app.db).value); assert.equal((await call('system.integrityCheck')).data.ok, true);
  assert.equal(app.db.get(`SELECT COUNT(*) n FROM purchases WHERE status = 'posted'`).n, 1);
});

test('records are permanent; lists, filters and dashboard figures work; cashier has no access', async () => {
  const { call, app, buy, pepsi } = await setup();
  const a = (await buy()).data; await buy({ supplierInvoiceNo: 'XYZ-9' });
  await call('purchases.return', { idempotencyKey: key(), supplierId: pepsi, items: [{ productId: 1, unit: 'piece', qty: 12 }] });
  assert.throws(() => app.db.run('UPDATE purchases SET subtotal = 1'), /cannot be edited/); assert.throws(() => app.db.run('DELETE FROM purchases'), /cannot be deleted/);
  assert.throws(() => app.db.run('UPDATE purchase_items SET unit_qty = 9'), /cannot be edited/); assert.throws(() => app.db.run('DELETE FROM purchase_items'), /cannot be deleted/);
  const all = (await call('purchases.list', {})).data; assert.equal(all.count, 3); assert.equal(all.netTotal, 240000 * 2 - 48000);
  assert.deepEqual((await call('purchases.list', { search: 'xyz' })).data.rows.map((r) => r.purchaseNo), ['P-0002']);
  assert.deepEqual((await call('purchases.list', { kind: 'return' })).data.rows.map((r) => r.purchaseNo), ['PR-0001']);
  assert.equal((await call('purchases.list', { from: '2000-01-01', to: '2000-02-01' })).data.count, 0);
  assert.equal((await call('purchases.get', { id: a.id })).data.items[0].costPerBottle, 4000);
  const d = (await call('dashboard.summary', {})).data.metrics; assert.equal(d.purchases, 240000 * 2 - 48000); assert.equal(d.supplierPayable, 240000 * 2 - 48000);
  const cashier = await cashierOn(app, call); for (const ch of ['purchases.list', 'purchases.create', 'purchases.cancel', 'purchases.return']) assert.equal((await cashier(ch, { id: 1 })).error.code, 'FORBIDDEN', ch);
});

test('100 lines in one purchase; the books still balance after a mixed history', async () => {
  const { call, app, pepsi, inv } = await setup(); const ids = [];
  for (let i = 1; i <= 100; i++) ids.push((await call('products.create', { ...COLA, name: `Item ${i}`, brand: '', size: '', openingPacks: 0, bottlesPerCarton: '', bottlesPerCrate: '', costPrice: '10', retailPrice: '12', wholesalePrice: '11' })).data.id);
  const r = await call('purchases.create', { idempotencyKey: key(), supplierId: pepsi, paymentMethod: 'credit', items: ids.map((id, i) => ({ productId: id, unit: 'pack', qty: 1, costPerBottle: String(10 + (i % 3)) })) });
  assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.data.items.length, 100);
  assert.equal(inv(app.db).ledger, inv(app.db).value);
  assert.match((await call('purchases.create', { idempotencyKey: key(), supplierId: pepsi, items: [...ids, 1].map((id) => ({ productId: id, unit: 'piece', qty: 1, costPerBottle: '10' })) })).error.message, /At most 100/);
  const tb = J.trialBalance(app.db); assert.equal(tb.reduce((s, x) => s + x.debit - x.credit, 0), 0); assert.equal((await call('system.integrityCheck')).data.ok, true);
});
