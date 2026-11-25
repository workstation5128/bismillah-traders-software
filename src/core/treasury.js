'use strict';
/** Cash and bank accounts, and money moving between them. Transfers are never income or expense (except bank charges). */
const { bad, notFound, conflict } = require('./errors');
const { toPaise } = require('./money');
const { audit } = require('./audit');
const { nextNumber } = require('./sequences');
const journal = require('./journal');
const dates = require('./dates');
const settings = require('./settings');
const sync = require('./sync');

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));
const key = (v) => { const k = String(v || ''); if (!/^[A-Za-z0-9-]{8,64}$/.test(k)) throw bad('Missing request id. Please try again.'); return k; };
function amount(v, label = 'Amount', field = 'amount') {
  let p; try { p = toPaise(v); } catch { throw bad(`${label} is not a valid amount.`, { [field]: true }); }
  if (p <= 0) throw bad(`${label} must be more than zero.`, { [field]: true }); if (p > 1000000000000) throw bad(`${label} is unrealistically large.`, { [field]: true });
  return p;
}
function pickDate(v) {
  const d = v == null || v === '' ? dates.today() : String(v);
  if (!isDate(d)) throw bad('Date is not valid.', { date: true }); if (d > dates.today()) throw bad('The date cannot be in the future.', { date: true });
  return d;
}

/** Ledger account code that receives/pays money for a payment method. */
function accountFor(db, method, bankAccountId) {
  if (method === 'cash') return '1000';
  const find = (id) => db.get(`SELECT a.code FROM bank_accounts b JOIN accounts a ON a.id = b.account_id WHERE b.id = ? AND b.is_active = 1`, Number(id));
  if (bankAccountId != null && bankAccountId !== '') { const b = find(bankAccountId); if (!b) throw bad('Choose a valid bank account.', { bankAccountId: true }); return b.code; }
  const def = settings.get(db, 'default_bank_account_id', ''); if (def) { const b = find(def); if (b) return b.code; }
  return '1010';
}
/** 'cash' or a bank account id -> ledger code */
function codeOf(db, ref) {
  if (ref === 'cash') return '1000';
  const b = db.get(`SELECT a.code FROM bank_accounts b JOIN accounts a ON a.id = b.account_id WHERE b.id = ?`, Number(ref)); if (!b) throw bad('Choose a valid account.');
  return b.code;
}
const nameOf = (db, code) => db.get('SELECT name FROM accounts WHERE code = ?', code)?.name || code;
function balanceOf(db, code, upTo) {
  return db.get(`SELECT COALESCE(SUM(l.debit - l.credit),0) v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
                  WHERE a.code = ? AND e.entry_date <= ?`, code, upTo || '9999-12-31').v;
}

function createBank(db, user, { name, accountNo, openingBalance, idempotencyKey }) {
  const n = String(name ?? '').trim().replace(/\s+/g, ' '); if (!n) throw bad('Bank account name is required.', { name: true }); if (n.length > 60) throw bad('Name is too long.', { name: true });
  if (db.get('SELECT 1 x FROM bank_accounts WHERE name = ? COLLATE NOCASE', n)) throw bad('A bank account with this name already exists.', { name: true });
  const opening = openingBalance === '' || openingBalance == null ? 0 : amount(openingBalance, 'Opening balance', 'openingBalance');
  return db.tx(() => {
    const m = db.get(`SELECT COALESCE(MAX(CAST(code AS INTEGER)), 1010) m FROM accounts WHERE code BETWEEN '1011' AND '1099'`).m;
    const accId = db.run(`INSERT INTO accounts(code,name,type,is_system) VALUES (?,?,'asset',1)`, String(m + 1), `Bank: ${n}`).lastInsertRowid;
    const id = db.run('INSERT INTO bank_accounts(name,account_no,account_id) VALUES (?,?,?)', n, String(accountNo ?? '').trim().slice(0, 40), accId).lastInsertRowid;
    if (opening > 0) moneyTx(db, user, { kind: 'opening', to: id, amount: String(opening / 100), idempotencyKey: key(idempotencyKey || `bank-open-${id}-${Date.now()}`), note: 'Opening balance' });
    if (!settings.get(db, 'default_bank_account_id', '')) db.run(`INSERT INTO settings(key,value) VALUES ('default_bank_account_id', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, String(id));
    audit(db, user, 'bank.created', 'bank_account', id, { name: n, opening });
    return { id };
  });
}
function setBankActive(db, user, id, active) {
  const b = db.get('SELECT * FROM bank_accounts WHERE id = ?', id); if (!b) throw notFound('Bank account not found.');
  db.tx(() => { db.run('UPDATE bank_accounts SET is_active = ? WHERE id = ?', active ? 1 : 0, id); audit(db, user, active ? 'bank.activated' : 'bank.deactivated', 'bank_account', id); });
}

function listAccounts(db) {
  const out = [{ id: 'cash', code: '1000', name: 'Cash in hand', accountNo: '', isActive: true, balance: balanceOf(db, '1000'), isCash: true }];
  const def = settings.get(db, 'default_bank_account_id', '');
  for (const b of db.all('SELECT b.*, a.code FROM bank_accounts b JOIN accounts a ON a.id = b.account_id ORDER BY b.name COLLATE NOCASE')) {
    out.push({ id: b.id, code: b.code, name: b.name, accountNo: b.account_no, isActive: !!b.is_active, balance: balanceOf(db, b.code), isDefault: String(b.id) === String(def) });
  }
  const loose = balanceOf(db, '1010'); if (loose !== 0) out.push({ id: 'other', code: '1010', name: 'Bank / digital money not assigned to an account', accountNo: '', isActive: true, balance: loose, isUnassigned: true });
  return out;
}

/** kind: opening | deposit | withdrawal | transfer | charge ;  from/to: 'cash' or a bank account id */
function moneyTx(db, user, input) {
  const k = key(input.idempotencyKey); const kind = input.kind; const amt = amount(input.amount); const date = pickDate(input.date);
  if (!['opening', 'deposit', 'withdrawal', 'transfer', 'charge'].includes(kind)) throw bad('Choose what kind of transaction this is.');
  const ref = String(input.reference ?? '').trim().slice(0, 60); const note = String(input.note ?? '').trim().slice(0, 200);
  return db.tx(() => {
    const dup = db.get('SELECT id, voucher_no FROM money_transactions WHERE idempotency_key = ?', k); if (dup) return { id: dup.id, voucherNo: dup.voucher_no, duplicate: true };
    let from = null, to = null, lines, desc;
    const isBank = (r) => r !== 'cash' && r !== '' && r != null;
    if (kind === 'opening') {
      to = codeOf(db, input.to); if (db.get(`SELECT 1 x FROM money_transactions WHERE kind = 'opening' AND to_code = ? AND status = 'posted'`, to)) throw conflict(`${nameOf(db, to)} already has an opening balance. Use an adjustment voucher to correct it.`);
      lines = [{ account: to, debit: amt }, { account: '3000', credit: amt }]; desc = `Opening balance: ${nameOf(db, to)}`;
    } else if (kind === 'deposit') {
      if (input.from !== 'cash' || !isBank(input.to)) throw bad('A deposit moves cash into a bank account.');
      from = '1000'; to = codeOf(db, input.to); lines = [{ account: to, debit: amt }, { account: from, credit: amt }]; desc = `Cash deposited to ${nameOf(db, to)}`;
    } else if (kind === 'withdrawal') {
      if (input.to !== 'cash' || !isBank(input.from)) throw bad('A withdrawal moves money from a bank account to cash.');
      from = codeOf(db, input.from); to = '1000'; lines = [{ account: to, debit: amt }, { account: from, credit: amt }]; desc = `Cash withdrawn from ${nameOf(db, from)}`;
    } else if (kind === 'transfer') {
      if (!isBank(input.from) || !isBank(input.to) || String(input.from) === String(input.to)) throw bad('Choose two different bank accounts.');
      from = codeOf(db, input.from); to = codeOf(db, input.to); lines = [{ account: to, debit: amt }, { account: from, credit: amt }]; desc = `Transfer from ${nameOf(db, from)} to ${nameOf(db, to)}`;
    } else {
      from = codeOf(db, input.from); const cat = db.get(`SELECT a.code FROM expense_categories c JOIN accounts a ON a.id = c.account_id WHERE c.name = 'Bank charges'`);
      to = cat.code; lines = [{ account: to, debit: amt }, { account: from, credit: amt }]; desc = `Bank charges on ${nameOf(db, from)}`;
    }
    const voucherNo = nextNumber(db, 'treasury');
    const id = db.run(`INSERT INTO money_transactions(voucher_no,kind,from_code,to_code,amount,entry_date,reference,note,idempotency_key,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      voucherNo, kind, from, to, amt, date, ref || null, note || null, k, user.id).lastInsertRowid;
    const je = journal.postEntry(db, { date, description: `${desc} (${voucherNo})${note ? ': ' + note : ''}`, lines, sourceType: 'treasury', sourceId: id, idempotencyKey: 'treasury:' + k, userId: user.id });
    db.run('UPDATE money_transactions SET journal_entry_id = ? WHERE id = ?', je.id, id);
    sync.touch(db, 'money', id);
    audit(db, user, 'treasury.' + kind, 'money_transaction', id, { voucherNo, amount: amt });
    return { id, voucherNo, duplicate: false, negative: from ? balanceOf(db, from) < 0 : false };
  });
}
function cancelMoney(db, user, id, reason) {
  const why = String(reason ?? '').trim(); if (why.length < 3) throw bad('Please write a reason.', { reason: true });
  return db.tx(() => {
    const t = db.get('SELECT * FROM money_transactions WHERE id = ?', id); if (!t) throw notFound('Transaction not found.');
    if (t.status === 'cancelled') throw conflict(`${t.voucher_no} has already been cancelled.`);
    const rev = journal.reverseEntry(db, t.journal_entry_id, { date: dates.today(), reason: why, userId: user.id });
    db.run(`UPDATE money_transactions SET status='cancelled', cancel_entry_id=?, cancelled_at=${NOW}, cancelled_by=?, cancel_reason=? WHERE id=?`, rev.id, user.id, why, id);
    sync.touch(db, 'money', id);
    audit(db, user, 'treasury.cancelled', 'money_transaction', id, { voucherNo: t.voucher_no, reason: why }); return { voucherNo: t.voucher_no };
  });
}
function listTx(db, { from, to, limit = 200 } = {}) {
  const w = []; const p = []; if (from) { w.push('entry_date >= ?'); p.push(from); } if (to) { w.push('entry_date <= ?'); p.push(to); }
  return db.all(`SELECT id, voucher_no AS voucherNo, kind, from_code AS fromCode, to_code AS toCode, amount, entry_date AS date, reference, note, status FROM money_transactions ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`, ...p, Math.min(Number(limit) || 200, 500))
    .map((r) => ({ ...r, fromName: r.fromCode ? nameOf(db, r.fromCode) : null, toName: r.toCode ? nameOf(db, r.toCode) : null }));
}
/** Statement of one cash/bank account: every posted line with a running balance. */
function statement(db, ref, { from, to } = {}) {
  const code = codeOf(db, ref);
  const rows = db.all(`SELECT e.entry_date AS date, e.entry_no AS entryNo, e.description, e.source_type AS sourceType, l.debit AS moneyIn, l.credit AS moneyOut
                         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE a.code = ? ORDER BY e.entry_date, e.id, l.id`, code);
  let run = 0; const all = rows.map((r) => { run += r.moneyIn - r.moneyOut; return { ...r, balance: run }; });
  const rows2 = all.filter((r) => (!from || r.date >= from) && (!to || r.date <= to));
  return { name: nameOf(db, code), code, rows: rows2, openingForRange: from ? (all.filter((r) => r.date < from).slice(-1)[0]?.balance ?? 0) : 0, balance: run,
    totalIn: rows2.reduce((s, r) => s + r.moneyIn, 0), totalOut: rows2.reduce((s, r) => s + r.moneyOut, 0) };
}

module.exports = { accountFor, codeOf, balanceOf, createBank, setBankActive, listAccounts, moneyTx, cancelMoney, listTx, statement, nameOf };
