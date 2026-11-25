'use strict';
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

function categories(db, { includeInactive } = {}) {
  return db.all(`SELECT c.id, c.name, c.is_system AS isSystem, c.is_active AS isActive, a.code FROM expense_categories c JOIN accounts a ON a.id = c.account_id ${includeInactive ? '' : 'WHERE c.is_active = 1'} ORDER BY c.is_system DESC, c.id`)
    .map((r) => ({ ...r, isSystem: !!r.isSystem, isActive: !!r.isActive }));
}
function addCategory(db, user, name) {
  const n = String(name ?? '').trim().replace(/\s+/g, ' '); if (!n) throw bad('Category name is required.', { name: true }); if (n.length > 50) throw bad('Name is too long.', { name: true });
  if (db.get('SELECT 1 x FROM expense_categories WHERE name = ? COLLATE NOCASE', n)) throw bad('This category already exists.', { name: true });
  return db.tx(() => {
    const m = db.get(`SELECT MAX(CAST(code AS INTEGER)) m FROM accounts WHERE code BETWEEN '6001' AND '6999'`).m || 6000;
    if (m >= 6999) throw bad('Too many expense categories.');
    const acc = db.run(`INSERT INTO accounts(code,name,type,is_system) VALUES (?,?,'expense',0)`, String(m + 1), n).lastInsertRowid;
    const id = db.run('INSERT INTO expense_categories(name,account_id) VALUES (?,?)', n, acc).lastInsertRowid; audit(db, user, 'expense.category_added', 'expense_category', id, { name: n }); return { id };
  });
}
function setCategoryActive(db, user, id, active) {
  const c = db.get('SELECT * FROM expense_categories WHERE id = ?', id); if (!c) throw notFound('Category not found.');
  db.tx(() => { db.run('UPDATE expense_categories SET is_active = ? WHERE id = ?', active ? 1 : 0, id); audit(db, user, active ? 'expense.category_enabled' : 'expense.category_disabled', 'expense_category', id); });
}

function create(db, user, input) {
  const k = String(input.idempotencyKey || ''); if (!/^[A-Za-z0-9-]{8,64}$/.test(k)) throw bad('Missing request id. Please try again.');
  let amt; try { amt = toPaise(input.amount); } catch { throw bad('Amount is not a valid amount.', { amount: true }); }
  if (amt <= 0) throw bad('Amount must be more than zero.', { amount: true }); if (amt > 1000000000000) throw bad('Amount is unrealistically large.', { amount: true });
  const desc = String(input.description ?? '').trim().replace(/\s+/g, ' '); if (!desc) throw bad('Please describe the expense.', { description: true }); if (desc.length > 200) throw bad('Description is too long.', { description: true });
  const method = input.method || 'cash'; if (!['cash', 'bank', 'other'].includes(method)) throw bad('Choose how it was paid.', { method: true });
  const date = input.date == null || input.date === '' ? dates.today() : String(input.date);
  if (!isDate(date)) throw bad('Date is not valid.', { date: true }); if (date > dates.today()) throw bad('The date cannot be in the future.', { date: true });
  const ref = String(input.reference ?? '').trim().slice(0, 60);
  return db.tx(() => {
    const dup = db.get('SELECT id, voucher_no FROM expenses WHERE idempotency_key = ?', k); if (dup) return { id: dup.id, voucherNo: dup.voucher_no, duplicate: true };
    const cat = db.get(`SELECT c.*, a.code FROM expense_categories c JOIN accounts a ON a.id = c.account_id WHERE c.id = ?`, Number(input.categoryId));
    if (!cat) throw bad('Choose a category.', { categoryId: true }); if (!cat.is_active) throw bad(`The category "${cat.name}" is disabled.`);
    const money = treasury.accountFor(db, method, input.bankAccountId);
    const voucherNo = nextNumber(db, 'expense_voucher');
    const id = db.run(`INSERT INTO expenses(voucher_no,expense_date,category_id,description,amount,method,bank_account_id,reference,idempotency_key,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      voucherNo, date, cat.id, desc, amt, method, input.bankAccountId ? Number(input.bankAccountId) : null, ref || null, k, user.id).lastInsertRowid;
    const je = journal.postEntry(db, { date, description: `Expense ${voucherNo} - ${cat.name}: ${desc}`, lines: [{ account: cat.code, debit: amt }, { account: money, credit: amt }], sourceType: 'expense', sourceId: id, idempotencyKey: 'expense:' + k, userId: user.id });
    db.run('UPDATE expenses SET journal_entry_id = ? WHERE id = ?', je.id, id);
    sync.touch(db, 'expense', id);
    audit(db, user, 'expense.created', 'expense', id, { voucherNo, category: cat.name, amount: amt });
    return { id, voucherNo, duplicate: false };
  });
}
function cancel(db, user, id, reason) {
  const why = String(reason ?? '').trim(); if (why.length < 3) throw bad('Please write a reason.', { reason: true });
  return db.tx(() => {
    const e = db.get('SELECT * FROM expenses WHERE id = ?', id); if (!e) throw notFound('Expense not found.'); if (e.status === 'cancelled') throw conflict(`${e.voucher_no} has already been cancelled.`);
    const rev = journal.reverseEntry(db, e.journal_entry_id, { date: dates.today(), reason: why, userId: user.id });
    db.run(`UPDATE expenses SET status='cancelled', cancel_entry_id=?, cancelled_at=${NOW}, cancelled_by=?, cancel_reason=? WHERE id=?`, rev.id, user.id, why, id);
    sync.touch(db, 'expense', id);
    audit(db, user, 'expense.cancelled', 'expense', id, { voucherNo: e.voucher_no, reason: why }); return { voucherNo: e.voucher_no };
  });
}
function list(db, { from, to, categoryId, search, status } = {}) {
  const w = []; const p = [];
  if (from) { w.push('x.expense_date >= ?'); p.push(from); } if (to) { w.push('x.expense_date <= ?'); p.push(to); } if (categoryId) { w.push('x.category_id = ?'); p.push(Number(categoryId)); }
  if (status === 'posted' || status === 'cancelled') { w.push('x.status = ?'); p.push(status); }
  if (search) { const q = `%${String(search).trim()}%`; w.push('(x.description LIKE ? OR x.reference LIKE ? OR x.voucher_no LIKE ?)'); p.push(q, q, q); }
  const W = w.length ? 'WHERE ' + w.join(' AND ') : '';
  const rows = db.all(`SELECT x.id, x.voucher_no AS voucherNo, x.expense_date AS date, c.name AS category, x.description, x.amount, x.method, x.reference, x.status FROM expenses x JOIN expense_categories c ON c.id = x.category_id ${W} ORDER BY x.expense_date DESC, x.id DESC LIMIT 500`, ...p);
  const byCat = db.all(`SELECT c.name AS category, COALESCE(SUM(x.amount),0) total FROM expenses x JOIN expense_categories c ON c.id = x.category_id ${W ? W + " AND x.status = 'posted'" : "WHERE x.status = 'posted'"} GROUP BY c.id ORDER BY total DESC`, ...p);
  return { rows, total: byCat.reduce((s, r) => s + r.total, 0), byCategory: byCat };
}
module.exports = { categories, addCategory, setCategoryActive, create, cancel, list };
