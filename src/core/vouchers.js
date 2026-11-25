'use strict';
/** General vouchers (payment / receipt / journal) and the register of ALL vouchers in the system. */
const { bad, notFound, conflict } = require('./errors');
const { toPaise } = require('./money');
const { audit } = require('./audit');
const { nextNumber } = require('./sequences');
const journal = require('./journal');
const treasury = require('./treasury');
const dates = require('./dates');
const sync = require('./sync');

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));
const MONEY = (code) => code === '1000' || /^10\d\d$/.test(code);
const BLOCKED = ['1100', '2000'];   // customer / supplier control accounts: use the customer or supplier screens so the right person is charged

/** Accounts that may be chosen on a voucher. */
function chooseAccounts(db) { return db.all(`SELECT code, name, type FROM accounts WHERE is_active = 1 AND code NOT IN ('1100','2000') ORDER BY code`).map((a) => ({ ...a, isMoney: MONEY(a.code) })); }

function create(db, user, input) {
  const kind = input.kind; if (!['payment', 'receipt', 'journal'].includes(kind)) throw bad('Choose a voucher type.');
  const k = String(input.idempotencyKey || ''); if (!/^[A-Za-z0-9-]{8,64}$/.test(k)) throw bad('Missing request id. Please try again.');
  const date = input.date == null || input.date === '' ? dates.today() : String(input.date);
  if (!isDate(date)) throw bad('Date is not valid.', { date: true }); if (date > dates.today()) throw bad('The date cannot be in the future.', { date: true });
  const desc = String(input.description ?? '').trim().replace(/\s+/g, ' '); if (!desc) throw bad('Please write a description.', { description: true }); if (desc.length > 200) throw bad('Description is too long.', { description: true });
  const ref = String(input.reference ?? '').trim().slice(0, 60);
  return db.tx(() => {
    const dup = db.get('SELECT id, voucher_no FROM gen_vouchers WHERE idempotency_key = ?', k); if (dup) return { id: dup.id, voucherNo: dup.voucher_no, duplicate: true };
    let lines, total, method = null;
    if (kind === 'journal') {
      if (!Array.isArray(input.lines) || input.lines.length < 2) throw bad('A journal voucher needs at least two lines.');
      let d = 0, c = 0;
      lines = input.lines.map((l, i) => {
        if (BLOCKED.includes(String(l.account))) throw bad(`Line ${i + 1}: use the Customers or Suppliers screen for that account.`);
        const dd = l.debit === '' || l.debit == null ? 0 : toPaise(l.debit), cc = l.credit === '' || l.credit == null ? 0 : toPaise(l.credit);
        if (dd < 0 || cc < 0 || (dd > 0) === (cc > 0)) throw bad(`Line ${i + 1}: enter either a debit or a credit.`);
        d += dd; c += cc; return { account: String(l.account), debit: dd, credit: cc, memo: String(l.memo ?? '').slice(0, 100) || null };
      });
      if (d !== c) throw bad(`Debits (${d / 100}) and credits (${c / 100}) must be equal.`); total = d;
    } else {
      let amt; try { amt = toPaise(input.amount); } catch { throw bad('Amount is not a valid amount.', { amount: true }); } if (amt <= 0) throw bad('Amount must be more than zero.', { amount: true }); total = amt;
      const acct = String(input.accountCode ?? ''); if (BLOCKED.includes(acct)) throw bad('Use the Customers or Suppliers screen for that account.', { accountCode: true });
      if (MONEY(acct) || !acct) throw bad('Choose the account this voucher is for (not cash or bank).', { accountCode: true });
      method = input.method || 'cash'; if (!['cash', 'bank', 'other'].includes(method)) throw bad('Choose how it was paid.', { method: true });
      const money = treasury.accountFor(db, method, input.bankAccountId);
      lines = kind === 'payment' ? [{ account: acct, debit: amt }, { account: money, credit: amt }] : [{ account: money, debit: amt }, { account: acct, credit: amt }];
    }
    const voucherNo = nextNumber(db, kind === 'payment' ? 'payment_voucher' : kind === 'receipt' ? 'receipt_voucher' : 'journal_voucher');
    const id = db.run(`INSERT INTO gen_vouchers(voucher_no,kind,entry_date,description,reference,amount,method,idempotency_key,created_by) VALUES (?,?,?,?,?,?,?,?,?)`, voucherNo, kind, date, desc, ref || null, total, method, k, user.id).lastInsertRowid;
    const je = journal.postEntry(db, { date, description: `${kind[0].toUpperCase() + kind.slice(1)} voucher ${voucherNo}: ${desc}`, lines, sourceType: 'voucher', sourceId: id, idempotencyKey: 'voucher-gen:' + k, userId: user.id });
    db.run('UPDATE gen_vouchers SET journal_entry_id = ? WHERE id = ?', je.id, id);
    sync.touch(db, 'genvoucher', id);
    audit(db, user, 'voucher.created', 'gen_voucher', id, { voucherNo, kind, amount: total }); return { id, voucherNo, duplicate: false };
  });
}
function cancel(db, user, id, reason) {
  const why = String(reason ?? '').trim(); if (why.length < 3) throw bad('Please write a reason.', { reason: true });
  return db.tx(() => {
    const v = db.get('SELECT * FROM gen_vouchers WHERE id = ?', id); if (!v) throw notFound('Voucher not found.'); if (v.status === 'cancelled') throw conflict(`${v.voucher_no} has already been cancelled.`);
    const rev = journal.reverseEntry(db, v.journal_entry_id, { date: dates.today(), reason: why, userId: user.id });
    db.run(`UPDATE gen_vouchers SET status='cancelled', cancel_entry_id=?, cancelled_at=${NOW}, cancelled_by=?, cancel_reason=? WHERE id=?`, rev.id, user.id, why, id);
    sync.touch(db, 'genvoucher', id);
    audit(db, user, 'voucher.cancelled', 'gen_voucher', id, { voucherNo: v.voucher_no, reason: why }); return { voucherNo: v.voucher_no };
  });
}

const TYPE_LABEL = { receipt: 'Receipt (customer)', payment: 'Payment (supplier)', adjustment: 'Adjustment', expense: 'Expense', treasury: 'Bank / cash', gen_payment: 'Payment voucher', gen_receipt: 'Receipt voucher', gen_journal: 'Journal voucher' };
/** Every voucher in the system in one list. type is the table family: party | expense | treasury | gen */
function register(db, { from, to, type, search, status } = {}) {
  const parts = [
    `SELECT 'party' AS family, v.id, v.voucher_no AS voucherNo, v.entry_date AS date, v.kind AS kind, v.amount, v.status,
            (CASE v.party_type WHEN 'customer' THEN (SELECT name FROM customers WHERE id = v.party_id) ELSE (SELECT name FROM suppliers WHERE id = v.party_id) END) || COALESCE(' - ' || v.note, '') AS description, v.journal_entry_id AS je FROM party_vouchers v`,
    `SELECT 'expense', x.id, x.voucher_no, x.expense_date, 'expense', x.amount, x.status, c.name || ': ' || x.description, x.journal_entry_id FROM expenses x JOIN expense_categories c ON c.id = x.category_id`,
    `SELECT 'treasury', t.id, t.voucher_no, t.entry_date, t.kind, t.amount, t.status, COALESCE(t.note, t.kind), t.journal_entry_id FROM money_transactions t`,
    `SELECT 'gen', g.id, g.voucher_no, g.entry_date, g.kind, g.amount, g.status, g.description, g.journal_entry_id FROM gen_vouchers g`,
  ];
  const w = []; const p = [];
  if (from) { w.push('date >= ?'); p.push(from); } if (to) { w.push('date <= ?'); p.push(to); } if (type) { w.push('family = ?'); p.push(type); }
  if (status === 'posted' || status === 'cancelled') { w.push('status = ?'); p.push(status); }
  if (search) { const q = `%${String(search).trim()}%`; w.push('(voucherNo LIKE ? OR description LIKE ?)'); p.push(q, q); }
  const rows = db.all(`SELECT * FROM (${parts.join(' UNION ALL ')}) ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY date DESC, voucherNo DESC LIMIT 500`, ...p)
    .map((r) => ({ ...r, label: TYPE_LABEL[r.family === 'gen' ? 'gen_' + r.kind : r.family === 'party' ? r.kind : r.family] || r.kind }));
  return { rows };
}
/** Everything needed to print a voucher: its header and the ledger lines it posted. */
function detail(db, family, id) {
  const q = { party: 'SELECT voucher_no, entry_date, journal_entry_id, status, cancel_reason, note AS description, reference FROM party_vouchers WHERE id = ?',
    expense: 'SELECT voucher_no, expense_date AS entry_date, journal_entry_id, status, cancel_reason, description, reference FROM expenses WHERE id = ?',
    treasury: 'SELECT voucher_no, entry_date, journal_entry_id, status, cancel_reason, note AS description, reference FROM money_transactions WHERE id = ?',
    gen: 'SELECT voucher_no, entry_date, journal_entry_id, status, cancel_reason, description, reference FROM gen_vouchers WHERE id = ?' }[family];
  if (!q) throw bad('Unknown voucher type.'); const v = db.get(q, id); if (!v) throw notFound('Voucher not found.');
  const e = db.get('SELECT entry_no, description FROM journal_entries WHERE id = ?', v.journal_entry_id);
  const lines = db.all(`SELECT a.code, a.name, l.debit, l.credit, l.memo, l.party_type AS partyType, l.party_id AS partyId FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.entry_id = ? ORDER BY l.id`, v.journal_entry_id)
    .map((l) => ({ ...l, partyName: l.partyType ? (db.get(`SELECT name FROM ${l.partyType === 'customer' ? 'customers' : 'suppliers'} WHERE id = ?`, l.partyId)?.name || null) : null }));
  return { voucherNo: v.voucher_no, date: v.entry_date, status: v.status, cancelReason: v.cancel_reason, description: v.description || e.description, reference: v.reference, entryNo: e.entry_no, narration: e.description, lines,
    totalDebit: lines.reduce((s, l) => s + l.debit, 0), totalCredit: lines.reduce((s, l) => s + l.credit, 0) };
}
module.exports = { create, cancel, register, detail, chooseAccounts };
