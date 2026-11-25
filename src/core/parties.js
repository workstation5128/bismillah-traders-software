'use strict';
/**
 * Customers and suppliers share one engine. Money owed lives in the journal:
 *   customer balance = Customer Receivables (1100) debits - credits   (positive = customer owes you)
 *   supplier balance = Supplier Payables (2000) credits - debits      (positive = you owe supplier)
 * Nothing here stores a balance; it is always derived from posted entries, so it can never drift.
 */
const { bad, notFound, conflict } = require('./errors');
const { toPaise } = require('./money');
const { audit } = require('./audit');
const { nextNumber } = require('./sequences');
const journal = require('./journal');
const dates = require('./dates');
const treasury = require('./treasury');
const sync = require('./sync');

const KIND = {
  customer: { table: 'customers', acct: '1100', label: 'Customer', sign: 1, voucher: 'receipt', seq: 'receipt_voucher' },
  supplier: { table: 'suppliers', acct: '2000', label: 'Supplier', sign: -1, voucher: 'payment', seq: 'payment_voucher' },
};
const kind = (t) => { if (!KIND[t]) throw bad('Unknown account type.'); return KIND[t]; };
const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
const METHOD_ACCOUNT = { cash: '1000', bank: '1010', other: '1010' };   // real bank accounts arrive in Stage 6
const METHODS = Object.keys(METHOD_ACCOUNT);

// ---------- validation ----------
function text(v, label, max, { required = false, field } = {}) {
  const s = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (required && !s) throw bad(`${label} is required.`, field && { [field]: true });
  if (s.length > max) throw bad(`${label} is too long (max ${max} characters).`, field && { [field]: true });
  return s;
}
function phone(v) {
  const s = text(v, 'Phone', 25);
  if (s && !/^[0-9+()\-\s]{5,25}$/.test(s)) throw bad('Phone number can only contain digits, spaces, + and -.', { phone: true });
  return s;
}
function amount(v, label, field, { min = 1, allowNegative = false } = {}) {
  let p; try { p = toPaise(v); } catch { throw bad(`${label} is not a valid amount.`, { [field]: true }); }
  if (!allowNegative && p < min) throw bad(`${label} must be more than zero.`, { [field]: true });
  if (Math.abs(p) > 1000000000000) throw bad(`${label} is unrealistically large.`, { [field]: true });
  return p;
}
const parse = (i) => ({ name: text(i.name, 'Name', 80, { required: true, field: 'name' }), phone: phone(i.phone), address: text(i.address, 'Address', 200), notes: text(i.notes, 'Notes', 200) });

// ---------- balances ----------
function balance(db, type, id) { return journal.partyBalance(db, type, id); }
function totalOutstanding(db, type) {
  const k = kind(type);
  const expr = k.sign === 1 ? 'SUM(l.debit - l.credit)' : 'SUM(l.credit - l.debit)';
  return db.get(`SELECT COALESCE(SUM(b),0) v FROM (SELECT ${expr} b FROM journal_lines l JOIN accounts a ON a.id = l.account_id
                   WHERE a.code = ? AND l.party_type = ? GROUP BY l.party_id HAVING b > 0)`, k.acct, type).v;
}

// ---------- create / update ----------
function create(db, user, type, input) {
  const k = kind(type); const f = parse(input);
  const opening = input.openingBalance === '' || input.openingBalance == null ? 0 : amount(input.openingBalance, 'Opening balance', 'openingBalance', { allowNegative: true });
  const dup = db.get(`SELECT id FROM ${k.table} WHERE name = ? COLLATE NOCASE AND phone = ? ${type === 'customer' ? 'AND is_system = 0' : ''}`, f.name, f.phone);
  if (dup) throw bad(`${k.label} "${f.name}"${f.phone ? ' with this phone number' : ''} already exists.`, { name: true });
  return db.tx(() => {
    const id = db.run(`INSERT INTO ${k.table}(name,phone,address,notes) VALUES (?,?,?,?)`, f.name, f.phone, f.address, f.notes).lastInsertRowid;
    if (opening !== 0) {
      // positive = they owe you (customer) / you owe them (supplier); negative = advance paid
      const abs = Math.abs(opening); const increases = opening > 0;
      const lines = type === 'customer'
        ? (increases ? [{ account: '1100', debit: abs, partyType: type, partyId: id }, { account: '3000', credit: abs }]
                     : [{ account: '3000', debit: abs }, { account: '1100', credit: abs, partyType: type, partyId: id }])
        : (increases ? [{ account: '3000', debit: abs }, { account: '2000', credit: abs, partyType: type, partyId: id }]
                     : [{ account: '2000', debit: abs, partyType: type, partyId: id }, { account: '3000', credit: abs }]);
      journal.postEntry(db, { date: dates.today(), description: `Opening balance: ${f.name}`, lines, sourceType: 'opening', sourceId: `${type}:${id}`, idempotencyKey: `opening:${type}:${id}`, userId: user.id });
    }
    sync.touch(db, type, id);
    audit(db, user, `${type}.created`, type, id, { name: f.name, opening });
    return { id };
  });
}

function update(db, user, type, id, input) {
  const k = kind(type); const cur = db.get(`SELECT * FROM ${k.table} WHERE id = ?`, id);
  if (!cur) throw notFound(`${k.label} not found.`);
  if (cur.is_system) throw bad('The Walk-in Customer is built in and cannot be changed.');
  const f = parse(input);
  const dup = db.get(`SELECT id FROM ${k.table} WHERE name = ? COLLATE NOCASE AND phone = ? AND id <> ? ${type === 'customer' ? 'AND is_system = 0' : ''}`, f.name, f.phone, id);
  if (dup) throw bad(`Another ${k.label.toLowerCase()} with this name and phone already exists.`, { name: true });
  db.tx(() => {
    db.run(`UPDATE ${k.table} SET name=?,phone=?,address=?,notes=?,updated_at=${NOW} WHERE id=?`, f.name, f.phone, f.address, f.notes, id);
    sync.touch(db, type, id);
    audit(db, user, `${type}.updated`, type, id, { name: f.name });
  });
}
function setActive(db, user, type, id, active) {
  const k = kind(type); const cur = db.get(`SELECT * FROM ${k.table} WHERE id = ?`, id);
  if (!cur) throw notFound(`${k.label} not found.`);
  if (cur.is_system) throw bad('The Walk-in Customer cannot be disabled.');
  db.tx(() => { db.run(`UPDATE ${k.table} SET is_active=?,updated_at=${NOW} WHERE id=?`, active ? 1 : 0, id); sync.touch(db, type, id); audit(db, user, `${type}.${active ? 'activated' : 'deactivated'}`, type, id); });
}

// ---------- reading ----------
const BAL_JOIN = (k, type) => `LEFT JOIN (SELECT l.party_id pid, SUM(l.debit) d, SUM(l.credit) c FROM journal_lines l JOIN accounts a ON a.id = l.account_id
   WHERE a.code = '${k.acct}' AND l.party_type = '${type}' GROUP BY l.party_id) b ON b.pid = x.id`;
const shape = (r, k) => ({ id: r.id, name: r.name, phone: r.phone, address: r.address, notes: r.notes, isActive: !!r.is_active, isSystem: !!r.is_system,
  balance: k.sign === 1 ? r.d - r.c : r.c - r.d, createdAt: r.created_at });

function list(db, type, { search, includeInactive, withBalanceOnly } = {}) {
  const k = kind(type); const where = type === 'customer' ? ['x.is_system = 0'] : ['1=1']; const params = [];
  if (!includeInactive) where.push('x.is_active = 1');
  if (search) { const s = `%${String(search).trim()}%`; where.push('(x.name LIKE ? OR x.phone LIKE ? OR x.address LIKE ?)'); params.push(s, s, s); }
  const rows = db.all(`SELECT x.*, COALESCE(b.d,0) d, COALESCE(b.c,0) c FROM ${k.table} x ${BAL_JOIN(k, type)} WHERE ${where.join(' AND ')} ORDER BY x.name COLLATE NOCASE`, ...params);
  let out = rows.map((r) => shape(r, k)); if (withBalanceOnly) out = out.filter((r) => r.balance !== 0);
  return out;
}
/** Fast lookup for the billing screen: by name or phone, active customers only. */
function search(db, type, q, limit = 12) {
  const k = kind(type); const s = String(q || '').trim();
  const like = `%${s}%`; const pre = `${s}%`;
  const rows = db.all(`SELECT x.*, COALESCE(b.d,0) d, COALESCE(b.c,0) c FROM ${k.table} x ${BAL_JOIN(k, type)}
      WHERE x.is_active = 1 ${type === 'customer' ? 'AND x.is_system = 0' : ''} AND (x.name LIKE ? OR x.phone LIKE ?)
      ORDER BY (x.name LIKE ?) DESC, (x.phone LIKE ?) DESC, x.name COLLATE NOCASE LIMIT ?`, like, like, pre, pre, limit);
  return rows.map((r) => shape(r, k));
}
function get(db, type, id) {
  const k = kind(type);
  const r = db.get(`SELECT x.*, COALESCE(b.d,0) d, COALESCE(b.c,0) c FROM ${k.table} x ${BAL_JOIN(k, type)} WHERE x.id = ?`, id);
  if (!r) throw notFound(`${k.label} not found.`);
  return { ...shape(r, k), summary: ledger(db, type, id).summary };
}
const walkIn = (db) => { const r = db.get('SELECT * FROM customers WHERE is_system = 1'); return { id: r.id, name: r.name }; };

/**
 * Full ledger with a running balance. Each posted line becomes one row, classified so the screen can show
 * Debit / Payment received / Other credit columns.
 */
function ledger(db, type, id, { from, to } = {}) {
  const k = kind(type);
  const rows = db.all(
    `SELECT e.id AS entryId, e.entry_date AS date, e.entry_no AS entryNo, e.description, e.source_type AS sourceType, e.source_id AS sourceId, e.reverses_id AS reverses,
            e.created_at AS createdAt, l.debit, l.credit, s.invoice_no AS invoiceNo, pu.purchase_no AS purchaseNo, v.voucher_no AS voucherNo, v.reference AS reference, v.method AS method, v.note AS note
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
       LEFT JOIN sales s ON e.source_type = 'sale' AND s.id = CAST(e.source_id AS INTEGER)
       LEFT JOIN purchases pu ON e.source_type IN ('purchase','purchase_return') AND pu.id = CAST(e.source_id AS INTEGER)
       LEFT JOIN party_vouchers v ON e.source_type IN ('receipt','payment','adjustment') AND v.id = CAST(e.source_id AS INTEGER)
      WHERE a.code = ? AND l.party_type = ? AND l.party_id = ? ORDER BY e.entry_date, e.id, l.id`, k.acct, type, id);
  const sum = { opening: 0, billed: 0, returns: 0, payments: 0, refunds: 0, adjustments: 0 };
  let run = 0; const out = [];
  for (const r of rows) {
    const rev = !!r.reverses; const inc = k.sign === 1 ? r.debit : r.credit; const dec = k.sign === 1 ? r.credit : r.debit;   // inc = raises the balance
    let cls; const ref = r.invoiceNo || r.purchaseNo || r.voucherNo || null;
    if (r.sourceType === 'opening') { cls = 'opening'; sum.opening += inc - dec; }
    else if (r.sourceType === 'sale' || r.sourceType === 'purchase') {
      if (!rev && inc) { cls = 'bill'; sum.billed += inc; } else if (!rev && dec) { cls = 'payment'; sum.payments += dec; }
      else if (rev && dec) { cls = 'return'; sum.returns += dec; } else { cls = 'refund'; sum.refunds += inc; }
    } else if (r.sourceType === 'purchase_return') {
      if (!rev && dec) { cls = 'return'; sum.returns += dec; } else if (!rev && inc) { cls = 'refund'; sum.refunds += inc; }
      else if (rev && inc) { cls = 'bill'; sum.billed += inc; } else { cls = 'payment'; sum.payments += dec; }
    } else if (r.sourceType === 'receipt' || r.sourceType === 'payment') {
      if (!rev) { cls = 'payment'; sum.payments += dec; } else { cls = 'refund'; sum.refunds += inc; }
    } else if (r.sourceType === 'adjustment') { cls = rev ? 'adjustment_cancel' : 'adjustment'; sum.adjustments += inc - dec; }
    else { cls = 'other'; sum.adjustments += inc - dec; }
    run += inc - dec;
    out.push({ ...r, kind: cls, ref, increase: inc, decrease: dec, balance: run });
  }
  const summary = { opening: sum.opening, totalBilled: sum.billed - sum.returns, totalPayments: sum.payments - sum.refunds, adjustments: sum.adjustments, balance: run };
  const filtered = out.filter((r) => (!from || r.date >= from) && (!to || r.date <= to));
  const openingForRange = from ? (out.filter((r) => r.date < from).slice(-1)[0]?.balance ?? 0) : 0;
  return { rows: filtered, summary, openingForRange };
}

// ---------- vouchers: receipts, payments, adjustments ----------
function voucherRow(db, id) {
  return db.get('SELECT * FROM party_vouchers WHERE id = ?', id);
}
function partyName(db, type, id) { const r = db.get(`SELECT name FROM ${kind(type).table} WHERE id = ?`, id); if (!r) throw notFound(`${kind(type).label} not found.`); return r.name; }
function idemKey(v) {
  const key = String(v || ''); if (!/^[A-Za-z0-9-]{8,64}$/.test(key)) throw bad('Missing request id. Please try again.');
  return key;
}

/** Customer pays you (kind receipt) or you pay a supplier (kind payment). */
function recordPayment(db, user, type, id, input) {
  const k = kind(type); const key = idemKey(input.idempotencyKey);
  const amt = amount(input.amount, 'Amount', 'amount');
  const method = input.method || 'cash'; if (!METHODS.includes(method)) throw bad('Choose how the money was paid.', { method: true });
  const ref = text(input.reference, 'Reference', 60); const note = text(input.note, 'Note', 200);
  return db.tx(() => {
    const dup = db.get('SELECT * FROM party_vouchers WHERE idempotency_key = ?', key);
    if (dup) return { id: dup.id, voucherNo: dup.voucher_no, duplicate: true, balance: balance(db, type, id) };
    const cur = db.get(`SELECT * FROM ${k.table} WHERE id = ?`, id);
    if (!cur) throw notFound(`${k.label} not found.`);
    if (cur.is_system) throw bad('Walk-in customers have no account. Choose or add a customer.');
    const before = balance(db, type, id); const date = dates.today(); const voucherNo = nextNumber(db, k.seq);
    const vid = db.run(`INSERT INTO party_vouchers(voucher_no,kind,party_type,party_id,amount,method,reference,note,entry_date,idempotency_key,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      voucherNo, k.voucher, type, id, amt, method, ref || null, note || null, date, key, user.id).lastInsertRowid;
    const cash = treasury.accountFor(db, method, input.bankAccountId);
    const lines = type === 'customer'
      ? [{ account: cash, debit: amt }, { account: '1100', credit: amt, partyType: type, partyId: id }]
      : [{ account: '2000', debit: amt, partyType: type, partyId: id }, { account: cash, credit: amt }];
    const je = journal.postEntry(db, { date, description: `${type === 'customer' ? 'Payment received from' : 'Payment made to'} ${cur.name} (${voucherNo})`, lines, sourceType: k.voucher, sourceId: vid, idempotencyKey: 'voucher:' + key, userId: user.id });
    db.run('UPDATE party_vouchers SET journal_entry_id = ? WHERE id = ?', je.id, vid);
    sync.touch(db, 'voucher', vid); sync.touch(db, type, id);
    audit(db, user, `${type}.${k.voucher}`, type, id, { voucherNo, amount: amt, method });
    return { id: vid, voucherNo, duplicate: false, balance: before - amt, overpaid: amt > Math.max(before, 0) };
  });
}

/** Admin correction: raise or lower a balance, always with a numbered voucher and a reason. */
function adjust(db, user, type, id, input) {
  const k = kind(type); const key = idemKey(input.idempotencyKey);
  const amt = amount(input.amount, 'Amount', 'amount');
  if (!['increase', 'decrease'].includes(input.direction)) throw bad('Choose increase or decrease.', { direction: true });
  const note = text(input.note, 'Reason', 200, { required: true, field: 'note' }); if (note.length < 3) throw bad('Please write a short reason.', { note: true });
  return db.tx(() => {
    const dup = db.get('SELECT * FROM party_vouchers WHERE idempotency_key = ?', key);
    if (dup) return { id: dup.id, voucherNo: dup.voucher_no, duplicate: true };
    const cur = db.get(`SELECT * FROM ${k.table} WHERE id = ?`, id); if (!cur) throw notFound(`${k.label} not found.`);
    if (cur.is_system) throw bad('The Walk-in Customer has no account.');
    const date = dates.today(); const voucherNo = nextNumber(db, 'adjustment_voucher');
    const vid = db.run(`INSERT INTO party_vouchers(voucher_no,kind,party_type,party_id,amount,direction,note,entry_date,idempotency_key,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      voucherNo, 'adjustment', type, id, amt, input.direction, note, date, key, user.id).lastInsertRowid;
    const inc = input.direction === 'increase'; const party = { partyType: type, partyId: id };
    // customer: increase = Dr receivable; supplier: increase = Cr payable. The other side is "Balance Adjustments" (5300).
    const lines = type === 'customer'
      ? (inc ? [{ account: '1100', debit: amt, ...party }, { account: '5300', credit: amt }] : [{ account: '5300', debit: amt }, { account: '1100', credit: amt, ...party }])
      : (inc ? [{ account: '5300', debit: amt }, { account: '2000', credit: amt, ...party }] : [{ account: '2000', debit: amt, ...party }, { account: '5300', credit: amt }]);
    const je = journal.postEntry(db, { date, description: `Balance adjustment (${input.direction}) for ${cur.name} (${voucherNo}): ${note}`, lines, sourceType: 'adjustment', sourceId: vid, idempotencyKey: 'voucher:' + key, userId: user.id });
    db.run('UPDATE party_vouchers SET journal_entry_id = ? WHERE id = ?', je.id, vid);
    sync.touch(db, 'voucher', vid); sync.touch(db, type, id);
    audit(db, user, `${type}.adjustment`, type, id, { voucherNo, amount: amt, direction: input.direction, note });
    return { id: vid, voucherNo, duplicate: false, balance: balance(db, type, id) };
  });
}

function cancelVoucher(db, user, voucherId, reason) {
  const why = text(reason, 'Reason', 200, { required: true, field: 'reason' }); if (why.length < 3) throw bad('Please write a short reason.', { reason: true });
  return db.tx(() => {
    const v = voucherRow(db, voucherId); if (!v) throw notFound('Voucher not found.');
    if (v.status === 'cancelled') throw conflict(`${v.voucher_no} has already been cancelled.`);
    const rev = journal.reverseEntry(db, v.journal_entry_id, { date: dates.today(), reason: why, userId: user.id });
    db.run(`UPDATE party_vouchers SET status='cancelled', cancel_entry_id=?, cancelled_at=${NOW}, cancelled_by=?, cancel_reason=? WHERE id=?`, rev.id, user.id, why, voucherId);
    sync.touch(db, 'voucher', voucherId); sync.touch(db, v.party_type, v.party_id);
    audit(db, user, 'voucher.cancelled', v.party_type, v.party_id, { voucherNo: v.voucher_no, reason: why });
    return { voucherNo: v.voucher_no, balance: balance(db, v.party_type, v.party_id) };
  });
}
function vouchers(db, type, id) {
  return db.all(`SELECT v.id, v.voucher_no AS voucherNo, v.kind, v.amount, v.direction, v.method, v.reference, v.note, v.entry_date AS date, v.status, v.cancel_reason AS cancelReason, v.created_at AS createdAt, u.username AS user
                   FROM party_vouchers v LEFT JOIN users u ON u.id = v.created_by WHERE v.party_type = ? AND v.party_id = ? ORDER BY v.id DESC`, type, id);
}

module.exports = { KIND, METHODS, METHOD_ACCOUNT, create, update, setActive, list, search, get, ledger, walkIn, balance, totalOutstanding, recordPayment, adjust, cancelVoucher, vouchers, amount };
