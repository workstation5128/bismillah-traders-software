'use strict';
process.env.TZ = 'Asia/Karachi';
const test = require('node:test'); const assert = require('node:assert/strict');
const { adminApp, cashierOn, acct, key } = require('./helpers');
const J = require('../src/core/journal'); const dates = require('../src/core/dates');

const COLA = { name: 'Cola', brand: 'Coca-Cola', category: 'Soft drinks', size: '500ml', openingPacks: 50, bottlesPerPack: 12, bottlesPerCarton: 48, bottlesPerCrate: 24, costPrice: '40', retailPrice: '45', wholesalePrice: '43', lowStockAlert: 60 };
async function setup() {
  const ctx = await adminApp(); const { call } = ctx;
  const cola = (await call('products.create', COLA)).data.id;
  const bank = (await call('bank.create', { name: 'HBL Goraya', accountNo: '1234', openingBalance: '50000' })).data.id;
  const cat = async (name) => (await call('expenses.list', {})).data.categories.find((c) => c.name === name).id;
  const bill = (extra = {}) => call('sales.create', { idempotencyKey: key(), billType: 'retail', paymentMethod: 'cash', items: [{ productId: cola, unit: 'pack', qty: 2 }], ...extra });
  return { ...ctx, cola, bank, cat, bill };
}
const cashBal = (db) => acct(db, '1000').net;

test('expense categories: the ten from your list plus bank charges, custom ones can be added', async () => {
  const { call } = await adminApp(); const r = (await call('expenses.list', {})).data;
  for (const n of ['Shop rent', 'Electricity', 'Employee salaries', 'Fuel', 'Vehicle expenses', 'Loading / unloading', 'Transport', 'Maintenance', 'Telephone / internet', 'Miscellaneous']) assert.ok(r.categories.some((c) => c.name === n), n);
  const add = await call('expenses.addCategory', { name: 'Ice and cooling' }); assert.equal(add.ok, true);
  assert.match((await call('expenses.addCategory', { name: 'ice AND cooling' })).error.message, /already exists/); assert.match((await call('expenses.addCategory', { name: ' ' })).error.message, /required/);
  assert.equal((await call('expenses.list', {})).data.categories.length, 12);
});

test('expense: posts to its own account, cash or bank, numbered, cancellable once', async () => {
  const { call, app, cat, bank } = await setup();
  const rent = await call('expenses.create', { idempotencyKey: key(), categoryId: await cat('Shop rent'), description: 'November rent', amount: '15000', method: 'cash', reference: 'RCPT-1' });
  assert.equal(rent.data.voucherNo, 'EV-0001'); assert.equal(cashBal(app.db), -1500000); assert.equal(acct(app.db, '6001').net, 1500000);
  const fuel = await call('expenses.create', { idempotencyKey: key(), categoryId: await cat('Fuel'), description: 'Van fuel', amount: '2500.50', method: 'bank', bankAccountId: bank });
  assert.equal(fuel.ok, true); assert.equal((await call('bank.accounts', {})).data.accounts.find((a) => a.id === bank).balance, 5000000 - 250050);
  const k = key(); const a = await call('expenses.create', { idempotencyKey: k, categoryId: await cat('Fuel'), description: 'x', amount: '1' }); const b = await call('expenses.create', { idempotencyKey: k, categoryId: await cat('Fuel'), description: 'x', amount: '1' });
  assert.equal(b.data.duplicate, true); assert.equal(b.data.id, a.data.id);
  const bad = async (extra, re) => { const r = await call('expenses.create', { idempotencyKey: key(), categoryId: await cat('Fuel'), description: 'd', amount: '5', ...extra }); assert.match(r.error.message, re); };
  await bad({ amount: '0' }, /more than zero/); await bad({ amount: 'x' }, /not a valid amount/); await bad({ description: ' ' }, /describe/); await bad({ date: '2999-01-01' }, /future/); await bad({ method: 'barter' }, /how it was paid/); await bad({ categoryId: 999 }, /Choose a category/);
  const list = (await call('expenses.list', {})).data; assert.equal(list.total, 1500000 + 250050 + 100); assert.equal(list.byCategory[0].category, 'Shop rent');
  assert.equal((await call('expenses.cancel', { id: rent.data.id, reason: 'Wrong month' })).ok, true); assert.equal(cashBal(app.db), -100, 'only the Rs.1 expense is left in cash');
  assert.match((await call('expenses.cancel', { id: rent.data.id, reason: 'again' })).error.message, /already been cancelled/);
  assert.throws(() => app.db.run('UPDATE expenses SET amount = 1'), /cannot be edited/); assert.throws(() => app.db.run('DELETE FROM expenses'), /cannot be deleted/);
  assert.equal((await call('system.integrityCheck')).data.ok, true);
});

test('bank and cash: opening balance, deposit, withdrawal, transfer, charges - transfers are never income or expense', async () => {
  const { call, app, bank } = await setup();
  const second = (await call('bank.create', { name: 'Meezan', openingBalance: '' })).data.id;
  const t = (p) => call('bank.transaction', { idempotencyKey: key(), ...p });
  assert.equal((await t({ kind: 'opening', to: 'cash', amount: '20000' })).ok, true); assert.match((await t({ kind: 'opening', to: 'cash', amount: '5' })).error.message, /already has an opening balance/);
  const dep = await t({ kind: 'deposit', from: 'cash', to: bank, amount: '8000' }); assert.equal(dep.data.voucherNo.startsWith('TR-'), true);
  await t({ kind: 'withdrawal', from: bank, to: 'cash', amount: '1000' }); await t({ kind: 'transfer', from: bank, to: second, amount: '10000' }); await t({ kind: 'charge', from: bank, amount: '35.50' });
  const acc = (await call('bank.accounts', {})).data.accounts; const bal = (id) => acc.find((a) => a.id === id).balance;
  assert.equal(bal('cash'), 2000000 - 800000 + 100000); assert.equal(bal(bank), 5000000 + 800000 - 100000 - 1000000 - 3550); assert.equal(bal(second), 1000000);
  const pl = (await call('reports.profitLoss', { from: '2000-01-01', to: '2100-01-01' })).data; assert.equal(pl.totalSales, 0); assert.equal(pl.expenses, 3550, 'only the bank charge is an expense');
  assert.match((await t({ kind: 'deposit', from: bank, to: bank, amount: '5' })).error.message, /cash into a bank/); assert.match((await t({ kind: 'transfer', from: bank, to: bank, amount: '5' })).error.message, /two different/);
  assert.match((await t({ kind: 'transfer', from: bank, to: 999, amount: '5' })).error.message, /valid account/); assert.match((await t({ kind: 'deposit', from: 'cash', to: bank, amount: '0' })).error.message, /more than zero/);
  const over = await t({ kind: 'withdrawal', from: second, to: 'cash', amount: '999999' }); assert.equal(over.ok, true); assert.equal(over.data.negative, true, 'allowed, but the screen is warned that the balance went below zero');
  const k = key(); const a = await call('bank.transaction', { idempotencyKey: k, kind: 'deposit', from: 'cash', to: bank, amount: '1' }); const b = await call('bank.transaction', { idempotencyKey: k, kind: 'deposit', from: 'cash', to: bank, amount: '1' }); assert.equal(b.data.duplicate, true); assert.equal(b.data.id, a.data.id);
  const st = (await call('bank.statement', { account: bank })).data; assert.equal(st.rows[0].moneyIn, 5000000); assert.equal(st.balance, st.rows[st.rows.length - 1].balance); assert.equal(st.balance, bal(bank) + 100, 'statement includes the Rs.1 deposit made after the balances were read');
  assert.equal((await call('bank.cancelTransaction', { id: dep.data.id, reason: 'Wrong amount' })).ok, true); assert.match((await call('bank.cancelTransaction', { id: dep.data.id, reason: 'again' })).error.message, /already been cancelled/);
  assert.equal((await call('system.integrityCheck')).data.ok, true);
});

test('customer, supplier and bill payments go to the chosen bank account (or the default)', async () => {
  const { call, app, bank, bill } = await setup(); const second = (await call('bank.create', { name: 'Meezan', openingBalance: '' })).data.id;
  const c = (await call('customers.create', { name: 'Ali', phone: '0301-1111111' })).data.id; const sup = (await call('suppliers.create', { name: 'Pepsi', phone: '042-1112233' })).data.id;
  const bal = async (id) => (await call('bank.accounts', {})).data.accounts.find((a) => a.id === id).balance;
  await call('customers.receivePayment', { id: c, amount: '100', method: 'bank', bankAccountId: second, idempotencyKey: key() }); assert.equal(await bal(second), 10000);
  await call('customers.receivePayment', { id: c, amount: '50', method: 'other', idempotencyKey: key() }); assert.equal(await bal(bank), 5000000 + 5000, 'no account chosen: the default bank account');
  await call('suppliers.pay', { id: sup, amount: '30', method: 'bank', bankAccountId: second, idempotencyKey: key() }); assert.equal(await bal(second), 10000 - 3000);
  await bill({ customerId: c, paymentMethod: 'bank', bankAccountId: second }); assert.equal(await bal(second), 10000 - 3000 + 108000);
  assert.match((await call('customers.receivePayment', { id: c, amount: '5', method: 'bank', bankAccountId: 999, idempotencyKey: key() })).error.message, /valid bank account/);
  await call('bank.setActive', { id: second, active: false }); assert.match((await call('customers.receivePayment', { id: c, amount: '5', method: 'bank', bankAccountId: second, idempotencyKey: key() })).error.message, /valid bank account/);
  assert.equal(acct(app.db, '1010').net, 0, 'nothing falls into the unassigned account once accounts exist');
});

test('general vouchers: payment, receipt and journal; balanced, numbered, printable, cancellable', async () => {
  const { call, app } = await setup();
  const acc = (await call('vouchers.accounts', {})).data.accounts; assert.ok(!acc.some((a) => a.code === '1100' || a.code === '2000'));
  const pay = await call('vouchers.create', { kind: 'payment', idempotencyKey: key(), accountCode: '6004', amount: '700', method: 'cash', description: 'Fuel advance to driver', reference: 'V-9' });
  assert.equal(pay.ok, true, JSON.stringify(pay)); assert.match(pay.data.voucherNo, /^PV-/); assert.equal(acct(app.db, '6004').net, 70000);
  const rec = await call('vouchers.create', { kind: 'receipt', idempotencyKey: key(), accountCode: '3000', amount: '5000', method: 'cash', description: 'Owner added capital' }); assert.match(rec.data.voucherNo, /^RV-/); assert.equal(acct(app.db, '3000').net, -(600 * 4000 + 5000000 + 500000), 'opening stock + bank opening + the capital receipt');
  const jv = await call('vouchers.create', { kind: 'journal', idempotencyKey: key(), description: 'Reclass', lines: [{ account: '6011', debit: '300' }, { account: '6004', credit: '300' }] }); assert.match(jv.data.voucherNo, /^JV-/);
  const bad = (p, re) => call('vouchers.create', { idempotencyKey: key(), description: 'd', ...p }).then((r) => assert.match(r.error.message, re));
  await bad({ kind: 'journal', lines: [{ account: '6011', debit: '300' }, { account: '6004', credit: '299' }] }, /must be equal/); await bad({ kind: 'journal', lines: [{ account: '6011', debit: '300' }] }, /at least two/);
  await bad({ kind: 'journal', lines: [{ account: '6011', debit: '3', credit: '3' }, { account: '6004', credit: '0' }] }, /either a debit or a credit/); await bad({ kind: 'journal', lines: [{ account: '1100', debit: '1' }, { account: '6004', credit: '1' }] }, /Customers or Suppliers/);
  await bad({ kind: 'payment', accountCode: '1000', amount: '5' }, /not cash or bank/); await bad({ kind: 'payment', accountCode: '6004', amount: '0' }, /more than zero/); await bad({ kind: 'party', amount: '1' }, /voucher type/); await bad({ kind: 'payment', accountCode: '6004', amount: '5', description: '' }, /description/);
  const reg = (await call('vouchers.register', { type: 'gen' })).data.rows; assert.equal(reg.length, 3); assert.deepEqual(reg.map((r) => r.family), ['gen', 'gen', 'gen']);
  const d = (await call('vouchers.detail', { family: 'gen', id: jv.data.id })).data; assert.equal(d.totalDebit, 30000); assert.equal(d.totalCredit, 30000); assert.deepEqual(d.lines.map((l) => l.code), ['6011', '6004']);
  assert.equal((await call('vouchers.cancelGeneral', { id: pay.data.id, reason: 'Wrong account' })).ok, true); assert.equal(acct(app.db, '6004').net, -30000, 'the cancelled payment is gone; the journal voucher credit remains');
  assert.throws(() => app.db.run('UPDATE gen_vouchers SET amount = 1'), /cannot be edited/);
});

test('voucher register covers every kind of voucher in the system', async () => {
  const { call, bank, cat, bill } = await setup(); const c = (await call('customers.create', { name: 'Ali', phone: '0301-1111111' })).data.id;
  await call('customers.receivePayment', { id: c, amount: '10', method: 'cash', idempotencyKey: key() }); await call('customers.adjust', { id: c, amount: '1', direction: 'increase', note: 'Missed', idempotencyKey: key() });
  await call('expenses.create', { idempotencyKey: key(), categoryId: await cat('Fuel'), description: 'F', amount: '5' }); await call('bank.transaction', { idempotencyKey: key(), kind: 'deposit', from: 'cash', to: bank, amount: '1' });
  await call('vouchers.create', { kind: 'journal', idempotencyKey: key(), description: 'J', lines: [{ account: '6011', debit: '1' }, { account: '6004', credit: '1' }] });
  const r = (await call('vouchers.register', {})).data.rows; assert.deepEqual([...new Set(r.map((x) => x.family))].sort(), ['expense', 'gen', 'party', 'treasury']);
  assert.ok(r.some((x) => x.voucherNo.startsWith('RV-')) && r.some((x) => x.voucherNo.startsWith('AV-')) && r.some((x) => x.voucherNo.startsWith('EV-')) && r.some((x) => x.voucherNo.startsWith('TR-')) && r.some((x) => x.voucherNo.startsWith('JV-')));
  assert.equal(new Set(r.map((x) => x.voucherNo)).size, r.length, 'voucher numbers are unique across all types');
  assert.equal((await call('vouchers.register', { type: 'party' })).data.rows.length, 2); assert.equal((await call('vouchers.register', { search: 'Fuel' })).data.rows.length, 1);
  const one = r.find((x) => x.family === 'party' && x.kind === 'receipt'); const d = (await call('vouchers.detail', { family: 'party', id: one.id })).data; assert.equal(d.lines.find((l) => l.partyName).partyName, 'Ali'); assert.equal(d.totalDebit, d.totalCredit);
  assert.ok(bill);
});

test('daily sheet comes from real transactions: opening + movements = closing, and it matches the cash account', async () => {
  const { call, app, bank, cat, bill } = await setup(); const today = dates.today();
  await call('bank.transaction', { idempotencyKey: key(), kind: 'opening', to: 'cash', amount: '10000' });
  await bill();                                                                                                    // cash sale Rs.1,080
  const ali = (await call('customers.create', { name: 'Ali', phone: '0301-1111111', openingBalance: '300' })).data.id;
  await bill({ customerId: ali, paymentMethod: 'cash', paid: '200', items: [{ productId: 1, unit: 'pack', qty: 1 }] });   // Rs.540, cash 200, credit 340
  await bill({ paymentMethod: 'bank', bankAccountId: bank });                                                    // Rs.1,080 by bank: not cash
  await call('customers.receivePayment', { id: ali, amount: '100', method: 'cash', idempotencyKey: key() });
  const sup = (await call('suppliers.create', { name: 'Pepsi', phone: '042-1112233' })).data.id; await call('suppliers.pay', { id: sup, amount: '400', method: 'cash', idempotencyKey: key() });
  await call('purchases.create', { idempotencyKey: key(), supplierId: sup, paymentMethod: 'cash', paid: '120', items: [{ productId: 1, unit: 'piece', qty: 10, costPerBottle: '40' }] });
  await call('expenses.create', { idempotencyKey: key(), categoryId: await cat('Fuel'), description: 'Fuel', amount: '250', method: 'cash' });
  await call('bank.transaction', { idempotencyKey: key(), kind: 'deposit', from: 'cash', to: bank, amount: '1000' });
  const sh = (await call('dailysheet.get', { date: today })).data;
  const row = (label) => sh.cashRows.find((r) => r.label === label)?.amount;
  assert.equal(sh.openingCash, 0); assert.equal(row('Opening cash entered'), 1000000); assert.equal(row('Cash sales (net of cancelled bills)'), 108000 + 20000);
  assert.equal(row('Customer payments received'), 10000); assert.equal(row('Supplier payments'), -40000); assert.equal(row('Cash paid on purchases (net of returns)'), -12000); assert.equal(row('Expenses'), -25000); assert.equal(row('Cash deposited to bank'), -100000);
  assert.equal(sh.closingCash, 1000000 + 128000 + 10000 - 40000 - 12000 - 25000 - 100000); assert.equal(sh.closingCash, sh.cashAccountBalance, 'closing cash equals the cash account, not a guess from sales');
  assert.equal(sh.totalBills, 3); assert.equal(sh.creditSales, 34000); assert.equal(sh.billsTotal, 108000 * 2 + 54000); assert.equal(sh.customerPayments, 10000 + 0); assert.equal(sh.supplierPayments, 40000);
  assert.equal(sh.bankDeposits, 100000); assert.equal(sh.expenses, 25000); assert.equal(sh.purchases, 40000, 'ten bottles at Rs.40');
  const tomorrow = new Date(Date.now() + 864e5); const next = dates.localDate(tomorrow);
  const sh2 = (await call('dailysheet.get', { date: next })).data; assert.equal(sh2.openingCash, sh.closingCash, 'tomorrow opens where today closed'); assert.equal(sh2.cashRows.length, 0);
  const past = (await call('dailysheet.get', { date: '2000-01-01' })).data; assert.equal(past.openingCash, 0); assert.equal(past.closingCash, 0);
  assert.match((await call('dailysheet.get', { date: 'soon' })).error.message, /valid date/);
  assert.ok(app);
});

test('profit and loss: Gross Profit = Net Sales - COGS; Net Operating Profit = Gross Profit - Expenses; collections and transfers are not sales or expenses', async () => {
  const { call, bank, cat, bill } = await setup(); const range = { from: '2000-01-01', to: '2100-01-01' };
  const ali = (await call('customers.create', { name: 'Ali', phone: '0301-1111111' })).data.id;
  await bill();                                                                                                       // retail 1080, cost 24 x 40 = 960
  await bill({ billType: 'wholesale', customerId: ali, paymentMethod: 'credit', discount: '16', items: [{ productId: 1, unit: 'carton', qty: 1 }] });     // wholesale 48 x 43 = 2064 - 16
  const dead = (await bill({ items: [{ productId: 1, unit: 'piece', qty: 10 }] })).data; await call('sales.cancel', { id: dead.id, reason: 'Test' });
  await call('customers.receivePayment', { id: ali, amount: '500', method: 'cash', idempotencyKey: key() });         // a collection, not a sale
  await call('bank.transaction', { idempotencyKey: key(), kind: 'deposit', from: 'cash', to: bank, amount: '100' });  // a transfer, not an expense
  await call('expenses.create', { idempotencyKey: key(), categoryId: await cat('Shop rent'), description: 'Rent', amount: '300' });
  const sup = (await call('suppliers.create', { name: 'Pepsi', phone: '042-1112233' })).data.id; await call('purchases.create', { idempotencyKey: key(), supplierId: sup, paymentMethod: 'cash', items: [{ productId: 1, unit: 'pack', qty: 1, costPerBottle: '40' }] });
  const pl = (await call('reports.profitLoss', range)).data;
  assert.equal(pl.retailSales, 108000 + 4500 * 10); assert.equal(pl.wholesaleSales, 206400); assert.equal(pl.salesReturns, 45000); assert.equal(pl.discounts, 1600);
  assert.equal(pl.netSales, 108000 + 206400 - 1600); assert.equal(pl.cogs, (24 + 48) * 4000); assert.equal(pl.grossProfit, pl.netSales - pl.cogs); assert.equal(pl.grossProfit, 108000 + 206400 - 1600 - 288000);
  assert.equal(pl.expenses, 30000); assert.deepEqual(pl.expensesByCategory, [{ category: 'Shop rent', amount: 30000 }]); assert.equal(pl.netOperatingProfit, pl.grossProfit - 30000);
  assert.equal(pl.netPurchases, 48000); assert.equal(pl.otherTotal, 0); assert.equal(pl.netProfit, pl.netOperatingProfit);
  const oneDay = (await call('reports.profitLoss', { from: '2000-01-01', to: '2000-01-31' })).data; assert.equal(oneDay.totalSales, 0); assert.equal(oneDay.netProfit, 0);
  const b = (await call('reports.balances', { asOf: '2100-01-01' })).data; assert.equal(b.customerOutstanding, 206400 - 1600 - 50000); assert.equal(b.supplierPayable, 0);
});

test('month closing: snapshot, lock, no duplicate closing, reopen only with reason and password', async () => {
  const { call, app, bill } = await setup(); const now = new Date(); const prev = new Date(now.getFullYear(), now.getMonth() - 1, 15); const month = dates.localDate(prev).slice(0, 7);
  // a purchase dated in the previous month (back-dated), then close that month
  const sup = (await call('suppliers.create', { name: 'Pepsi', phone: '042-1112233' })).data.id;
  await call('purchases.create', { idempotencyKey: key(), supplierId: sup, date: `${month}-10`, paymentMethod: 'credit', items: [{ productId: 1, unit: 'pack', qty: 1, costPerBottle: '40' }] });
  assert.match((await call('closing.close', { month: dates.today().slice(0, 7) })).error.message, /after it has ended/); assert.match((await call('closing.close', { month: '2026-13' })).error.message, /valid month/);
  const c = await call('closing.close', { month }); assert.equal(c.ok, true); assert.equal(c.data.snapshot.profitLoss.netPurchases, 48000); assert.equal(c.data.snapshot.balances.supplierPayable, 48000);
  assert.match((await call('closing.close', { month })).error.message, /already closed/);
  const locked = await call('purchases.create', { idempotencyKey: key(), supplierId: sup, date: `${month}-12`, paymentMethod: 'credit', items: [{ productId: 1, unit: 'pack', qty: 1, costPerBottle: '40' }] });
  assert.match(locked.error.message, /is closed/); assert.equal((await call('products.get', { id: 1 })).data.product.stockQty, 600 + 12, 'the refused purchase moved no stock');
  assert.equal((await call('expenses.create', { idempotencyKey: key(), categoryId: 1, description: 'late', amount: '5', date: `${month}-20` })).ok, false);
  assert.equal((await bill()).ok, true, 'today is in an open month: billing is not affected');
  assert.throws(() => app.db.run('DELETE FROM month_closings'), /cannot be deleted/); assert.throws(() => app.db.run(`UPDATE month_closings SET snapshot = '{}'`), /cannot be edited/);
  assert.match((await call('closing.reopen', { month, reason: 'abc', password: 'secret123' })).error.message, /at least 5/); assert.match((await call('closing.reopen', { month, reason: 'Missed a purchase', password: 'wrong' })).error.message, /password is not correct/);
  assert.equal((await call('closing.reopen', { month, reason: 'Missed a purchase', password: 'secret123' })).ok, true);
  assert.equal((await call('purchases.create', { idempotencyKey: key(), supplierId: sup, date: `${month}-12`, paymentMethod: 'credit', items: [{ productId: 1, unit: 'pack', qty: 1, costPerBottle: '40' }] })).ok, true, 'open again');
  const c2 = await call('closing.close', { month }); assert.equal(c2.ok, true); assert.equal(c2.data.snapshot.profitLoss.netPurchases, 96000, 'new snapshot includes the late purchase');
  const hist = (await call('closing.list', {})).data.closings; assert.deepEqual(hist.map((h) => h.status), ['closed', 'reopened']); assert.equal(hist[1].snapshot.profitLoss.netPurchases, 48000, 'the old snapshot is kept untouched');
  assert.equal((await call('closing.reopen', { month: '2000-01', reason: 'not closed at all', password: 'secret123' })).ok, false);
});

test('cashier cannot reach money screens; dashboard shows profit, expenses and bank for admins only where cost is involved', async () => {
  const { call, app, cat, bank, bill } = await setup(); await bill(); await call('expenses.create', { idempotencyKey: key(), categoryId: await cat('Fuel'), description: 'F', amount: '10' });
  const cashier = await cashierOn(app, call);
  for (const ch of ['expenses.list', 'expenses.create', 'bank.accounts', 'bank.create', 'bank.transaction', 'vouchers.register', 'vouchers.create', 'closing.list', 'closing.close', 'closing.reopen', 'reports.profitLoss']) assert.equal((await cashier(ch, {})).error.code, 'FORBIDDEN', ch);
  assert.equal((await cashier('bank.accountChoices', {})).ok, true, 'the billing screen needs the list of bank accounts');
  const d = (await call('dashboard.summary', {})).data.metrics; assert.equal(d.expenses, 1000); assert.equal(d.grossProfit, 108000 - 96000); assert.equal(d.netProfit, 12000 - 1000); assert.equal(d.bankBalance, 5000000);
  const cd = (await cashier('dashboard.summary', {})).data.metrics; assert.equal(cd.grossProfit, null); assert.equal(cd.netProfit, null); assert.equal(cd.stockValue, null);
  const ds = (await cashier('dailysheet.get', { date: dates.today() })).data; assert.equal(ds.grossProfit, null); assert.ok(bank);
});
