'use strict';
/**
 * Purchases and purchase returns.
 * A purchase is ONE transaction: number, lines, stock in, supplier payable, payment, and the accounts.
 * Cost is entered per single bottle. By default the product's cost price follows the latest purchase;
 * any difference on stock already in the shop is posted as an explicit Inventory Revaluation entry.
 */
const { bad, notFound, conflict } = require('./errors');
const { toPaise } = require('./money');
const { audit } = require('./audit');
const { nextNumber } = require('./sequences');
const journal = require('./journal');
const products = require('./products');
const units = require('./units');
const parties = require('./parties');
const treasury = require('./treasury');
const dates = require('./dates');
const sync = require('./sync');

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
const UNITS = ['piece', 'pack', 'carton', 'crate'];
const METHODS = ['cash', 'bank', 'other', 'credit'];
const blank = (v) => v === '' || v == null;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));

function money(v, label, field, { positive = false } = {}) {
  let p; try { p = toPaise(v); } catch { throw bad(`${label} is not a valid amount.`, { [field]: true }); }
  if (p < 0 || (positive && p === 0)) throw bad(`${label} must be ${positive ? 'more than zero' : 'zero or more'}.`, { [field]: true });
  if (p > 1000000000000) throw bad(`${label} is unrealistically large.`, { [field]: true });
  return p;
}

function create(db, user, input, kind = 'purchase') {
  const isReturn = kind === 'return';
  const key = String(input.idempotencyKey || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(key)) throw bad('Missing request id. Please start again.');
  if (!Array.isArray(input.items) || !input.items.length) throw bad('Add at least one product.');
  if (input.items.length > 100) throw bad('At most 100 product lines.');
  const date = blank(input.date) ? dates.today() : String(input.date);
  if (!isDate(date)) throw bad('Date is not valid.', { date: true });
  if (date > dates.today()) throw bad('The date cannot be in the future.', { date: true });
  const invNo = String(input.supplierInvoiceNo ?? '').trim().slice(0, 60);
  const note = String(input.note ?? '').trim().slice(0, 200); const payRef = String(input.paymentRef ?? '').trim().slice(0, 60);

  return db.tx(() => {
    const dup = db.get('SELECT id FROM purchases WHERE idempotency_key = ?', key);
    if (dup) return { ...get(db, dup.id), duplicate: true };
    const supplier = db.get('SELECT * FROM suppliers WHERE id = ?', Number(input.supplierId));
    if (!supplier) throw bad('Choose a supplier.', { supplierId: true });
    if (!supplier.is_active) throw bad(`${supplier.name} is disabled.`);

    const lines = []; const costByProduct = new Map(); let subtotal = 0;
    input.items.forEach((it, idx) => {
      const n = idx + 1; const row = db.get('SELECT * FROM products WHERE id = ?', Number(it.productId));
      if (!row) throw bad(`Line ${n}: product not found.`);
      const label = products.displayName(row);
      const p = { bottlesPerPack: row.bottles_per_pack, bottlesPerCarton: row.bottles_per_carton, bottlesPerCrate: row.bottles_per_crate };
      const unit = it.unit || 'piece'; if (!UNITS.includes(unit)) throw bad(`Line ${n}: choose a unit.`);
      const size = units.sizeOf(p, unit); if (size == null) throw bad(`Line ${n}: ${label} has no ${unit} size set.`);
      const qty = typeof it.qty === 'string' && /^\d+$/.test(it.qty.trim()) ? Number(it.qty.trim()) : it.qty;
      if (!Number.isInteger(qty) || qty < 1 || qty > 1000000) throw bad(`Line ${n}: quantity must be a whole number of at least 1.`);
      // Returns go back at the product's current cost; purchases use the cost typed on the line (per single bottle).
      const cost = isReturn ? row.cost_price : money(it.costPerBottle, `Line ${n}: cost price`, 'costPerBottle', { positive: true });
      if (cost <= 0) throw bad(`Line ${n}: ${label} has no cost price, so it cannot be returned at cost. Set a cost price first.`);
      if (costByProduct.has(row.id) && costByProduct.get(row.id) !== cost) throw bad(`${label} appears twice with different costs. Use one line, or the same cost.`);
      costByProduct.set(row.id, cost);
      const bottles = qty * size; const lineTotal = bottles * cost; subtotal += lineTotal;
      lines.push({ n, row, label, unit, qty, size, bottles, cost, lineTotal });
    });
    if (subtotal <= 0) throw bad('The total must be more than zero.');

    let method = input.paymentMethod ?? 'credit'; if (!METHODS.includes(method)) throw bad('Choose how it was paid.', { paymentMethod: true });
    let paid = method === 'credit' ? 0 : (blank(input.paid) ? subtotal : money(input.paid, 'Paid amount', 'paid'));
    if (paid > subtotal) throw bad('The paid amount is more than the total. To pay an older balance use Pay supplier.', { paid: true });
    if (paid === 0) method = 'credit';
    const remaining = subtotal - paid;

    const purchaseNo = nextNumber(db, isReturn ? 'purchase_return' : 'purchase');
    const id = db.run(`INSERT INTO purchases(purchase_no,kind,supplier_invoice_no,purchase_date,supplier_id,subtotal,paid,remaining,payment_method,payment_ref,note,update_cost,idempotency_key,created_by)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, purchaseNo, kind, invNo, date, supplier.id, subtotal, paid, remaining, method, payRef || null, note || null, input.updateCost === false ? 0 : 1, key, user.id).lastInsertRowid;
    for (const l of lines) {
      db.run(`INSERT INTO purchase_items(purchase_id,line_no,product_id,product_name,unit,unit_qty,unit_size,bottles,cost_per_bottle,line_total) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        id, l.n, l.row.id, l.label, l.unit, l.qty, l.size, l.bottles, l.cost, l.lineTotal);
      try {
        products.applyStock(db, { productId: l.row.id, change: isReturn ? -l.bottles : l.bottles, type: isReturn ? 'purchase_return' : 'purchase', refType: 'purchase', refId: purchaseNo, note: `${isReturn ? 'Return' : 'Purchase'} ${purchaseNo}`, userId: user.id, unitCost: l.cost });
      } catch (e) { if (isReturn && /Not enough stock/.test(e.message)) throw bad(e.message.replace('needed', 'to return')); throw e; }
    }
    // cost price follows the latest purchase (optional) and the Inventory account is brought in line, visibly
    if (!isReturn && input.updateCost !== false) {
      for (const [pid, cost] of costByProduct) {
        const cur = db.get('SELECT cost_price FROM products WHERE id = ?', pid);
        if (cur.cost_price !== cost) {
          db.run(`UPDATE products SET cost_price = ?, updated_at = ${NOW} WHERE id = ?`, cost, pid);
          const pr = db.get('SELECT retail_price, wholesale_price FROM products WHERE id = ?', pid);
          db.run('INSERT INTO product_price_history(product_id,cost_price,retail_price,wholesale_price,user_id) VALUES (?,?,?,?,?)', pid, cost, pr.retail_price, pr.wholesale_price, user.id);
        }
      }
    }

    // accounts
    const cashAcct = treasury.accountFor(db, method === 'credit' ? 'cash' : method, input.bankAccountId); const party = { partyType: 'supplier', partyId: supplier.id };
    const jl = isReturn
      ? [{ account: '2000', debit: subtotal, ...party, memo: purchaseNo }, { account: '1200', credit: subtotal }]
      : [{ account: '1200', debit: subtotal }, { account: '2000', credit: subtotal, ...party, memo: purchaseNo }];
    if (paid > 0) jl.push(...(isReturn ? [{ account: cashAcct, debit: paid }, { account: '2000', credit: paid, ...party }] : [{ account: '2000', debit: paid, ...party, memo: `Paid with ${purchaseNo}` }, { account: cashAcct, credit: paid }]));
    const je = journal.postEntry(db, { date, description: `${isReturn ? 'Purchase return' : 'Purchase'} ${purchaseNo} - ${supplier.name}${invNo ? ` (invoice ${invNo})` : ''}`, lines: jl,
      sourceType: isReturn ? 'purchase_return' : 'purchase', sourceId: id, idempotencyKey: `purchase:${key}`, userId: user.id });
    db.run('UPDATE purchases SET journal_entry_id = ? WHERE id = ?', je.id, id);
    products.syncInventoryValue(db, { userId: user.id, note: `${isReturn ? 'return' : 'purchase'} ${purchaseNo}`, date });
    sync.touch(db, 'purchase', id); sync.touch(db, 'supplier', supplier.id);
    audit(db, user, isReturn ? 'purchase.returned' : 'purchase.created', 'purchase', id, { purchaseNo, subtotal, supplier: supplier.name });
    return { ...get(db, id), duplicate: false };
  });
}

/** Undo a purchase (a correction). Refused if the goods have already been sold: use a purchase return then. Returns cannot be cancelled. */
function cancel(db, user, id, reason) {
  const why = String(reason ?? '').trim().replace(/\s+/g, ' ');
  if (why.length < 3) throw bad('Please write a reason.', { reason: true });
  return db.tx(() => {
    const p = db.get('SELECT * FROM purchases WHERE id = ?', id); if (!p) throw notFound('Purchase not found.');
    if (p.status === 'cancelled') throw conflict(`${p.purchase_no} has already been cancelled.`);
    if (p.kind === 'return') throw bad('A purchase return cannot be cancelled. Enter a new purchase instead.');
    journal.reverseEntry(db, p.journal_entry_id, { date: dates.today(), reason: `purchase ${p.purchase_no} cancelled: ${why}`, userId: user.id });
    for (const it of db.all('SELECT * FROM purchase_items WHERE purchase_id = ? ORDER BY line_no', id)) {
      try { products.applyStock(db, { productId: it.product_id, change: -it.bottles, type: 'purchase_return', refType: 'purchase', refId: p.purchase_no, note: `${p.purchase_no} cancelled: ${why}`, userId: user.id, unitCost: it.cost_per_bottle }); }
      catch (e) { if (/Not enough stock/.test(e.message)) throw bad(`Cannot cancel ${p.purchase_no}: some of this stock has already been sold. Use a purchase return for what is left.`); throw e; }
    }
    const rev = db.get('SELECT id FROM journal_entries WHERE reverses_id = ?', p.journal_entry_id);
    db.run(`UPDATE purchases SET status='cancelled', cancel_entry_id=?, cancelled_at=${NOW}, cancelled_by=?, cancel_reason=? WHERE id=?`, rev.id, user.id, why, id);
    products.syncInventoryValue(db, { userId: user.id, note: `cancelled ${p.purchase_no}` });
    sync.touch(db, 'purchase', id); sync.touch(db, 'supplier', p.supplier_id);
    audit(db, user, 'purchase.cancelled', 'purchase', id, { purchaseNo: p.purchase_no, reason: why });
    return get(db, id);
  });
}

function get(db, id) {
  const p = db.get(`SELECT p.*, s.name AS supplier_name, s.phone AS supplier_phone, u.display_name AS cashier FROM purchases p JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN users u ON u.id = p.created_by WHERE p.id = ?`, id);
  if (!p) throw notFound('Purchase not found.');
  const items = db.all('SELECT * FROM purchase_items WHERE purchase_id = ? ORDER BY line_no', id).map((i) => ({ lineNo: i.line_no, productId: i.product_id, name: i.product_name, unit: i.unit, unitQty: i.unit_qty, unitSize: i.unit_size, bottles: i.bottles, costPerBottle: i.cost_per_bottle, lineTotal: i.line_total }));
  return { id: p.id, purchaseNo: p.purchase_no, kind: p.kind, supplierInvoiceNo: p.supplier_invoice_no, date: p.purchase_date, supplier: { id: p.supplier_id, name: p.supplier_name, phone: p.supplier_phone },
    items, subtotal: p.subtotal, paid: p.paid, remaining: p.remaining, paymentMethod: p.payment_method, paymentRef: p.payment_ref, note: p.note, status: p.status, updateCost: !!p.update_cost,
    cancelReason: p.cancel_reason, cashier: p.cashier, createdAt: p.created_at };
}

function list(db, { from, to, search, status, kind, supplierId, limit = 100, offset = 0 } = {}) {
  const where = []; const params = [];
  if (from) { where.push('p.purchase_date >= ?'); params.push(from); } if (to) { where.push('p.purchase_date <= ?'); params.push(to); }
  if (status === 'posted' || status === 'cancelled') { where.push('p.status = ?'); params.push(status); }
  if (kind === 'purchase' || kind === 'return') { where.push('p.kind = ?'); params.push(kind); }
  if (supplierId) { where.push('p.supplier_id = ?'); params.push(Number(supplierId)); }
  if (search) { const q = `%${String(search).trim()}%`; where.push('(p.purchase_no LIKE ? OR p.supplier_invoice_no LIKE ? OR s.name LIKE ?)'); params.push(q, q, q); }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : ''; const lim = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500); const off = Math.max(parseInt(offset, 10) || 0, 0);
  const rows = db.all(`SELECT p.id, p.purchase_no AS purchaseNo, p.kind, p.supplier_invoice_no AS supplierInvoiceNo, p.purchase_date AS date, p.subtotal, p.paid, p.remaining, p.payment_method AS paymentMethod, p.status, s.name AS supplierName
                         FROM purchases p JOIN suppliers s ON s.id = p.supplier_id ${w} ORDER BY p.id DESC LIMIT ? OFFSET ?`, ...params, lim, off);
  const agg = db.get(`SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN p.status='posted' THEN (CASE WHEN p.kind='purchase' THEN p.subtotal ELSE -p.subtotal END) END),0) net FROM purchases p JOIN suppliers s ON s.id = p.supplier_id ${w}`, ...params);
  return { rows, count: agg.n, netTotal: agg.net };
}

module.exports = { create, cancel, get, list };
