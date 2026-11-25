'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { adminApp, cashierOn, acct, key } = require('./helpers');
const J = require('../src/core/journal');

const cust = (extra = {}) => ({ name: 'Ahmed Khan', phone: '0300-1234567', address: 'Mundakey', openingBalance: '', ...extra });
const mk = async (call, extra) => { const r = await call('customers.create', cust(extra)); assert.equal(r.ok, true, JSON.stringify(r)); return r.data.id; };
const bal = async (call, id) => (await call('customers.get', { id })).data.balance;

test('customer: validation, duplicates, walk-in is separate', async () => {
  const { call } = await adminApp();
  const bad = async (extra, re) => { const r = await call('customers.create', cust(extra)); assert.equal(r.ok, false); assert.match(r.error.message, re); };
  await bad({ name: ' ' }, /Name is required/);
  await bad({ phone: 'abc' }, /Phone number/);
  await bad({ openingBalance: 'lots' }, /Opening balance is not a valid amount/);
  const id = await mk(call);
  await bad({ name: 'ahmed khan' }, /already exists/);
  assert.equal((await call('customers.create', cust({ phone: '0311-0000000' }))).ok, true);          // same name, different phone is fine
  const list = (await call('customers.list', {})).data;
  assert.equal(list.customers.length, 2); assert.ok(!list.customers.some((c) => c.name === 'Walk-in Customer'));
  assert.equal(list.walkIn.name, 'Walk-in Customer');
  assert.ok(id);
});

test('opening balance goes through the accounts (udhaar and advance), and cannot be edited later', async () => {
  const { call, app } = await adminApp();
  const owes = await mk(call, { name: 'Owes Us', phone: '0300-1000001', openingBalance: '2,500.50' });
  const advance = await mk(call, { name: 'Paid Advance', phone: '0300-1000002', openingBalance: '-1000' });
  const clear = await mk(call, { name: 'Zero', phone: '0300-1000003' });
  assert.equal(await bal(call, owes), 250050); assert.equal(await bal(call, advance), -100000); assert.equal(await bal(call, clear), 0);
  assert.equal(acct(app.db, '1100').net, 250050 - 100000); assert.equal(acct(app.db, '3000').net, -(250050 - 100000));
  assert.equal(app.db.get(`SELECT COUNT(*) n FROM journal_entries WHERE source_type = 'opening'`).n, 2, 'no entry for a zero balance');
  await call('customers.update', { id: owes, name: 'Owes Us Ltd', phone: '0300-1000001', address: 'x' });
  assert.equal(await bal(call, owes), 250050, 'editing details never changes the balance');
  assert.equal((await call('customers.get', { id: owes })).data.summary.opening, 250050);
});

test('receive payment: partial, full, advance, bank method, double-click safe', async () => {
  const { call, app } = await adminApp();
  const id = await mk(call, { openingBalance: '1000' });
  const pay = (p) => call('customers.receivePayment', { id, idempotencyKey: key(), ...p });
  const k = key();
  const a = await call('customers.receivePayment', { id, amount: '400', method: 'cash', idempotencyKey: k });
  assert.equal(a.data.voucherNo, 'RV-0001'); assert.equal(a.data.balance, 60000); assert.equal(a.data.overpaid, false);
  const again = await call('customers.receivePayment', { id, amount: '400', method: 'cash', idempotencyKey: k });   // same click, second time
  assert.equal(again.data.duplicate, true); assert.equal(again.data.voucherNo, 'RV-0001'); assert.equal(await bal(call, id), 60000);
  const b = await pay({ amount: '100', method: 'bank', reference: 'TXN-77' });
  assert.equal(b.data.balance, 50000); assert.equal(acct(app.db, '1010').net, 10000); assert.equal(acct(app.db, '1000').net, 40000);
  const c = await pay({ amount: '700', method: 'other' });
  assert.equal(c.data.overpaid, true); assert.equal(await bal(call, id), -20000, 'extra is kept as advance, shown as negative');
  assert.match((await pay({ amount: '0' })).error.message, /more than zero/);
  assert.match((await pay({ amount: '-5' })).error.message, /more than zero/);
  assert.match((await pay({ amount: 'abc' })).error.message, /not a valid amount/);
  assert.match((await pay({ amount: '10', method: 'cheque' })).error.message, /how the money was paid/);
  assert.match((await call('customers.receivePayment', { id, amount: '10', idempotencyKey: 'x' })).error.message, /Missing request id/);
  assert.equal(app.db.get('SELECT COUNT(*) n FROM party_vouchers').n, 3, 'rejected attempts saved nothing');
});

test('cancelling a receipt restores the debt exactly, once', async () => {
  const { call } = await adminApp();
  const id = await mk(call, { openingBalance: '1000' });
  const r = (await call('customers.receivePayment', { id, amount: '1000', method: 'cash', idempotencyKey: key() })).data;
  assert.equal(await bal(call, id), 0);
  const vid = (await call('customers.ledger', { id })).data.vouchers[0].id;
  assert.match((await call('vouchers.cancel', { id: vid, reason: '' })).error.message, /Reason is required|short reason/);
  const c = await call('vouchers.cancel', { id: vid, reason: 'Entered by mistake' });
  assert.equal(c.ok, true); assert.equal(c.data.balance, 100000);
  assert.match((await call('vouchers.cancel', { id: vid, reason: 'again please' })).error.message, /already been cancelled/);
  assert.equal(await bal(call, id), 100000); assert.ok(r.voucherNo);
});

test('adjustments need a reason and use their own voucher and account', async () => {
  const { call, app } = await adminApp();
  const id = await mk(call, { openingBalance: '500' });
  const adj = (p) => call('customers.adjust', { id, idempotencyKey: key(), ...p });
  assert.match((await adj({ amount: '50', direction: 'decrease', note: '' })).error.message, /Reason is required/);
  assert.match((await adj({ amount: '50', direction: 'sideways', note: 'why' })).error.message, /increase or decrease/);
  const d = await adj({ amount: '50', direction: 'decrease', note: 'Discount given on old bill' });
  assert.equal(d.data.voucherNo, 'AV-0001'); assert.equal(d.data.balance, 45000);
  assert.equal((await adj({ amount: '20', direction: 'increase', note: 'Missed charge' })).data.balance, 47000);
  assert.equal(acct(app.db, '5300').net, 5000 - 2000, 'write-offs are an expense, increases reduce it');
});

test('ledger: running balance, classification, and totals that always add up', async () => {
  const { call, app } = await adminApp();
  const id = await mk(call, { openingBalance: '1000' });
  const t = { partyType: 'customer', partyId: id };
  // a bill of 800 with 300 paid at the counter (dated earlier), written through the journal exactly like billing does
  J.postEntry(app.db, { date: '2026-11-10', description: 'Bill B-X', sourceType: 'sale', sourceId: '999', lines: [
    { account: '1100', debit: 80000, ...t }, { account: '1000', debit: 30000 }, { account: '1100', credit: 30000, ...t }, { account: '4000', credit: 80000 }] });
  await call('customers.receivePayment', { id, amount: '200', method: 'cash', idempotencyKey: key() });
  await call('customers.adjust', { id, amount: '100', direction: 'decrease', note: 'Goodwill', idempotencyKey: key() });
  const { ledger } = (await call('customers.ledger', { id })).data;
  // the ledger is ordered by date, so the earlier bill comes before today's opening balance
  assert.deepEqual(ledger.rows.map((r) => r.kind), ['bill', 'payment', 'opening', 'payment', 'adjustment']);
  assert.deepEqual(ledger.rows.map((r) => r.balance), [80000, 50000, 150000, 130000, 120000]);
  const s = ledger.summary;
  assert.deepEqual(s, { opening: 100000, totalBilled: 80000, totalPayments: 50000, adjustments: -10000, balance: 120000 });
  assert.equal(s.opening + s.totalBilled - s.totalPayments + s.adjustments, s.balance, 'opening + bills - payments + adjustments = balance');
  assert.equal(s.balance, J.partyBalance(app.db, 'customer', id), 'ledger agrees with the accounts');
  const ranged = (await call('customers.ledger', { id, from: '2026-11-12' })).data.ledger;
  assert.equal(ranged.rows.length, 3); assert.equal(ranged.openingForRange, 50000, 'balance carried in from before the range');
});

test('suppliers: payable balance, payments reduce it, advance and cancel work', async () => {
  const { call, app } = await adminApp();
  const id = (await call('suppliers.create', { name: 'Pepsi Distributor', phone: '042-111', address: 'Lahore', openingBalance: '50000' })).data.id;
  const sup = async () => (await call('suppliers.get', { id })).data.balance;
  assert.equal(await sup(), 5000000);
  const p = await call('suppliers.pay', { id, amount: '20000', method: 'bank', reference: 'CHQ-1', idempotencyKey: key() });
  assert.equal(p.data.voucherNo, 'PV-0001'); assert.equal(p.data.balance, 3000000); assert.equal(await sup(), 3000000);
  assert.equal(acct(app.db, '1010').net, -2000000); assert.equal(acct(app.db, '2000').net, -(5000000 - 2000000));
  assert.equal((await call('suppliers.adjust', { id, amount: '1000', direction: 'decrease', note: 'Supplier credit note', idempotencyKey: key() })).data.balance, 2900000);
  const vid = (await call('suppliers.ledger', { id })).data.vouchers.find((v) => v.kind === 'payment').id;
  assert.equal((await call('vouchers.cancel', { id: vid, reason: 'Cheque bounced' })).data.balance, 4900000);
  const l = (await call('suppliers.ledger', { id })).data.ledger;
  assert.equal(l.summary.balance, 4900000); assert.equal(l.summary.opening, 5000000);
  assert.equal((await call('suppliers.create', { name: 'pepsi distributor', phone: '042-111' })).ok, false);
  assert.equal((await call('suppliers.list', {})).data.suppliers.length, 1);
});

test('search finds customers by name or phone and shows their balance', async () => {
  const { call } = await adminApp();
  await mk(call, { name: 'Ali Raza', phone: '0301-1111111', openingBalance: '300' });
  await mk(call, { name: 'Usman Butt', phone: '0302-2222222' });
  const q = async (s) => (await call('customers.search', { q: s })).data.customers.map((c) => `${c.name}:${c.balance}`);
  assert.deepEqual(await q('raza'), ['Ali Raza:30000']); assert.deepEqual(await q('0302'), ['Usman Butt:0']);
  assert.deepEqual(await q('walk'), [], 'walk-in is chosen separately, never found by search');
  assert.equal((await q('')).length, 2);
});

test('walk-in is protected; disabled customers keep their balance', async () => {
  const { call, app } = await adminApp();
  const walk = (await call('customers.list', {})).data.walkIn.id;
  assert.match((await call('customers.update', { id: walk, name: 'x' })).error.message, /built in/);
  assert.match((await call('customers.setActive', { id: walk, active: false })).error.message, /cannot be disabled/);
  assert.match((await call('customers.receivePayment', { id: walk, amount: '5', idempotencyKey: key() })).error.message, /no account/);
  const id = await mk(call, { openingBalance: '10' });
  await call('customers.setActive', { id, active: false });
  assert.equal((await call('customers.list', {})).data.customers.length, 0);
  assert.equal((await call('customers.list', { includeInactive: true })).data.customers[0].balance, 1000);
  assert.equal((await call('customers.search', { q: 'ahmed' })).data.customers.length, 0);
  assert.ok(app);
});

test('cashier can add customers and take payments, nothing more; suppliers are admin-only', async () => {
  const { call, app } = await adminApp(); const id = await mk(call, { openingBalance: '100' });
  const c = await cashierOn(app, call);
  assert.equal((await c('customers.create', cust({ name: 'Walk Up', phone: '0300-9999999' }))).ok, true);
  assert.equal((await c('customers.receivePayment', { id, amount: '10', method: 'cash', idempotencyKey: key() })).ok, true);
  assert.equal((await c('customers.list', {})).ok, true);
  for (const [ch, p] of [['customers.update', { id, name: 'x' }], ['customers.setActive', { id, active: false }], ['customers.adjust', { id, amount: '1', direction: 'decrease', note: 'abc', idempotencyKey: key() }],
    ['vouchers.cancel', { id: 1, reason: 'abc' }], ['suppliers.list', {}], ['suppliers.create', { name: 'S' }], ['suppliers.pay', { id: 1, amount: '1', idempotencyKey: key() }]]) {
    assert.equal((await c(ch, p)).error.code, 'FORBIDDEN', ch);
  }
});

test('vouchers cannot be deleted or edited at database level', async () => {
  const { call, app } = await adminApp(); const id = await mk(call, { openingBalance: '100' });
  await call('customers.receivePayment', { id, amount: '10', method: 'cash', idempotencyKey: key() });
  assert.throws(() => app.db.run('DELETE FROM party_vouchers'), /cannot be deleted/);
  assert.throws(() => app.db.run('UPDATE party_vouchers SET amount = 1'), /cannot be edited/);
});
