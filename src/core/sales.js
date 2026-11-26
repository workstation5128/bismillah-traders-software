'use strict';
/**
 * Billing. One bill = ONE database transaction that:
 *   numbers the invoice, saves the lines, deducts stock (never below zero), posts the accounting entry,
 *   and records the customer's balance before/after.
 * If anything fails, nothing is saved (no invoice number is used, no stock moves).
 * A bill is never edited: cancel it (stock returns, accounting reverses) and issue a new one.
 */
const { bad, denied, notFound, conflict } = require('./errors');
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
const returnables = require('./returnables');
const { can } = require('./permissions');

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
const MAX_LINES = 100;
const UNITS = ['piece', 'pack', 'carton', 'crate'];
const METHODS = ['cash', 'bank', 'other', 'credit'];

function money(v, label, field) {
  let p; try { p = toPaise(v); } catch { throw bad(`${label} is not a valid amount.`, { [field]: true }); }
  if (p < 0) throw bad(`${label} cannot be negative.`, { [field]: true });
  if (p > 1000000000000) throw bad(`${label} is unrealistically large.`, { [field]: true });
  return p;
}
const blank = (v) => v === '' || v == null;

function createSale(db, user, input) {
  const key = String(input.idempotencyKey || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(key)) throw bad('Missing bill id. Please start the bill again.');
  const billType = input.billType === 'wholesale' ? 'wholesale' : input.billType === 'retail' ? 'retail' : null;
  if (!billType) throw bad('Choose Retail or Wholesale.', { billType: true });
  if (!Array.isArray(input.items) || input.items.length === 0) throw bad('Add at least one product to the bill.');
  if (input.items.length > MAX_LINES) throw bad(`A bill can have at most ${MAX_LINES} product lines.`);
  const note = String(input.note ?? '').trim().slice(0, 200);
  const payRef = String(input.paymentRef ?? '').trim().slice(0, 60);

  return db.tx(() => {
    // 1. Duplicate protection: the same bill-on-screen can only ever be saved once.
    const dup = db.get('SELECT id FROM sales WHERE idempotency_key = ?', key);
    if (dup) return { ...getSale(db, dup.id, { canCost: can(user.permissions, 'products.view_cost') }), duplicate: true };

    // 2. Customer
    const customerId = Number(input.customerId) || parties.walkIn(db).id;
    const customer = db.get('SELECT * FROM customers WHERE id = ?', customerId);
    if (!customer) throw notFound('Customer not found.');
    if (!customer.is_active) throw bad(`${customer.name} is disabled. Choose another customer.`);
    const isWalkIn = !!customer.is_system;
    const hasEmpties = ['emptyBottlesGiven','emptyBottlesReturned'].some((k) => Number(input[k] || 0) > 0);
    if (hasEmpties && !can(user.permissions, 'customers.returnables')) throw denied('You do not have permission to record empty bottles.');
    if (hasEmpties && isWalkIn) throw bad('Choose a regular customer to track empty bottles on the bill.');

    // 3. Lines: prices come from the database (never trusted from the screen) unless an authorised user changed them
    const canEditPrice = can(user.permissions, 'billing.edit_price');
    const lines = []; let subtotal = 0; let cogs = 0;
    input.items.forEach((it, idx) => {
      const n = idx + 1; const row = db.get('SELECT * FROM products WHERE id = ?', Number(it.productId));
      if (!row) throw bad(`Line ${n}: product not found.`);
      const p = { id: row.id, name: row.name, brand: row.brand, size: row.size, bottlesPerPack: row.bottles_per_pack, bottlesPerCarton: row.bottles_per_carton, bottlesPerCrate: row.bottles_per_crate };
      const label = products.displayName(row);
      if (!row.is_active) throw bad(`Line ${n}: ${label} is inactive and cannot be sold.`);
      const unit = it.unit || 'piece'; if (!UNITS.includes(unit)) throw bad(`Line ${n}: choose a unit.`);
      const size = units.sizeOf(p, unit); if (size == null) throw bad(`Line ${n}: ${label} has no ${unit} size set.`);
      const qty = typeof it.qty === 'string' && /^\d+$/.test(it.qty.trim()) ? Number(it.qty.trim()) : it.qty;
      if (!Number.isInteger(qty) || qty < 1 || qty > 1000000) throw bad(`Line ${n}: quantity must be a whole number of at least 1.`);
      const tierPrice = billType === 'wholesale' ? row.wholesale_price : row.retail_price;
      const expected = tierPrice * size;
      let unitPrice = expected;
      if (!blank(it.unitPrice)) {
        const given = money(it.unitPrice, `Line ${n}: price`, 'unitPrice');
        if (given !== expected) {
          if (!canEditPrice) throw bad(`Line ${n}: you are not allowed to change the price of ${label}.`);
          unitPrice = given;
        }
      }
      const bottles = qty * size; const lineTotal = qty * unitPrice; const lineCost = bottles * row.cost_price;
      subtotal += lineTotal; cogs += lineCost;
      lines.push({ n, row, label, unit, qty, size, bottles, unitPrice, lineTotal, cost: row.cost_price, lineCost });
    });

    // 4. Totals
    const discount = blank(input.discount) ? 0 : money(input.discount, 'Discount', 'discount');
    if (discount > subtotal) throw bad('Discount cannot be more than the bill amount.', { discount: true });
    const total = subtotal - discount;
    if (total <= 0) throw bad('The bill total must be more than zero.');

    // 5. Payment
    let method = input.paymentMethod;
    if (!METHODS.includes(method)) throw bad('Choose how the customer is paying.', { paymentMethod: true });
    let paid = method === 'credit' ? 0 : (blank(input.paid) ? total : money(input.paid, 'Received amount', 'paid'));
    if (paid > total) throw bad('Received amount is more than the bill total. To take an old balance, use Receive Payment on the customer.', { paid: true });
    if (paid === 0) method = 'credit';
    const remaining = total - paid;
    if (isWalkIn && remaining > 0) throw bad('Walk-in customers must pay the full amount. Choose or add a customer to give udhaar.', { paid: true });

    // 6. Save
    const prev = isWalkIn ? 0 : parties.balance(db, 'customer', customerId);
    const invoiceNo = nextNumber(db, 'invoice'); const saleDate = dates.today();
    const saleId = db.run(
      `INSERT INTO sales(invoice_no,idempotency_key,sale_date,customer_id,bill_type,subtotal,discount,total,paid,remaining,payment_method,payment_ref,cogs,prev_balance,new_balance,note,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      invoiceNo, key, saleDate, customerId, billType, subtotal, discount, total, paid, remaining, method, payRef || null, cogs, prev, prev + remaining, note || null, user.id).lastInsertRowid;
    returnables.recordForSale(db, user, saleId, customerId, invoiceNo, input, saleDate);
    for (const l of lines) {
      db.run(`INSERT INTO sale_items(sale_id,line_no,product_id,product_name,unit,unit_qty,unit_size,bottles,unit_price,line_total,cost_per_bottle,line_cost) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        saleId, l.n, l.row.id, l.label, l.unit, l.qty, l.size, l.bottles, l.unitPrice, l.lineTotal, l.cost, l.lineCost);
      products.applyStock(db, { productId: l.row.id, change: -l.bottles, type: 'sale', refType: 'invoice', refId: invoiceNo, note: `Bill ${invoiceNo}`, userId: user.id, unitCost: l.cost });
    }

    // 7. Accounting (one balanced entry)
    const cashAcct = treasury.accountFor(db, method === 'credit' ? 'cash' : method, input.bankAccountId);
    const party = { partyType: 'customer', partyId: customerId };
    const jl = [];
    if (isWalkIn) jl.push({ account: cashAcct, debit: total });
    else {
      jl.push({ account: '1100', debit: total, ...party, memo: invoiceNo });
      if (paid > 0) jl.push({ account: cashAcct, debit: paid }, { account: '1100', credit: paid, ...party, memo: `Paid with ${invoiceNo}` });
    }
    if (discount > 0) jl.push({ account: '4200', debit: discount });
    jl.push({ account: billType === 'wholesale' ? '4010' : '4000', credit: subtotal });
    if (cogs > 0) jl.push({ account: '5000', debit: cogs }, { account: '1200', credit: cogs });
    const je = journal.postEntry(db, { date: saleDate, description: `Bill ${invoiceNo} - ${customer.name}`, lines: jl, sourceType: 'sale', sourceId: saleId, idempotencyKey: 'sale:' + key, userId: user.id });
    db.run('UPDATE sales SET journal_entry_id = ? WHERE id = ?', je.id, saleId);
    sync.touch(db, 'sale', saleId); if (!isWalkIn) sync.touch(db, 'customer', customerId);
    audit(db, user, 'sale.created', 'sale', saleId, { invoiceNo, total, customer: customer.name, lines: lines.length });
    return { ...getSale(db, saleId, { canCost: can(user.permissions, 'products.view_cost') }), duplicate: false };
  });
}

function cancelSale(db, user, saleId, reason) {
  const why = String(reason ?? '').trim().replace(/\s+/g, ' ');
  if (why.length < 3) throw bad('Please write a reason for cancelling this bill.', { reason: true });
  return db.tx(() => {
    const s = db.get('SELECT * FROM sales WHERE id = ?', saleId);
    if (!s) throw notFound('Bill not found.');
    if (s.status === 'cancelled') throw conflict(`Bill ${s.invoice_no} has already been cancelled.`);
    if (db.get('SELECT 1 x FROM sale_returns WHERE sale_id = ?', saleId)) throw conflict(`Bill ${s.invoice_no} has items already returned, so it cannot be cancelled as a whole. Return the remaining items instead.`);
    const rev = journal.reverseEntry(db, s.journal_entry_id, { date: dates.today(), reason: `bill ${s.invoice_no} cancelled: ${why}`, userId: user.id });
    for (const it of db.all('SELECT * FROM sale_items WHERE sale_id = ? ORDER BY line_no', saleId)) {
      products.applyStock(db, { productId: it.product_id, change: it.bottles, type: 'sale_return', refType: 'invoice', refId: s.invoice_no, note: `Bill ${s.invoice_no} cancelled: ${why}`, userId: user.id, unitCost: it.cost_per_bottle });
    }
    returnables.reverseSaleMovements(db, user, saleId, s.invoice_no, dates.today());
    db.run(`UPDATE sales SET status='cancelled', cancel_entry_id=?, cancelled_at=${NOW}, cancelled_by=?, cancel_reason=? WHERE id=?`, rev.id, user.id, why, saleId);
    sync.touch(db, 'sale', saleId); sync.touch(db, 'customer', s.customer_id);
    audit(db, user, 'sale.cancelled', 'sale', saleId, { invoiceNo: s.invoice_no, reason: why, total: s.total });
    return getSale(db, saleId, { canCost: can(user.permissions, 'products.view_cost') });
  });
}

function getSale(db, id, { canCost = false } = {}) {
  const s = db.get(`SELECT s.*, c.name AS customer_name, c.phone AS customer_phone, c.address AS customer_address, c.is_system AS walk_in, u.display_name AS cashier
                      FROM sales s JOIN customers c ON c.id = s.customer_id LEFT JOIN users u ON u.id = s.created_by WHERE s.id = ?`, id);
  if (!s) throw notFound('Bill not found.');
  const items = db.all(`SELECT i.*, COALESCE((SELECT SUM(r.bottles) FROM sale_return_items r WHERE r.sale_item_id = i.id),0) AS returned_bottles FROM sale_items i WHERE i.sale_id = ? ORDER BY i.line_no`, id).map((i) => ({ saleItemId: i.id, returnedBottles: i.returned_bottles,
    lineNo: i.line_no, productId: i.product_id, name: i.product_name, unit: i.unit, unitQty: i.unit_qty, unitSize: i.unit_size, bottles: i.bottles, unitPrice: i.unit_price, lineTotal: i.line_total,
    ...(canCost ? { costPerBottle: i.cost_per_bottle, lineCost: i.line_cost } : {}),
  }));
  return {
    id: s.id, invoiceNo: s.invoice_no, date: s.sale_date, timestamp: s.sale_ts, billType: s.bill_type, status: s.status,
    customer: { id: s.customer_id, name: s.customer_name, phone: s.customer_phone, address: s.customer_address, isWalkIn: !!s.walk_in },
    items, emptyMovements: returnables.getSaleMovements(db, id), subtotal: s.subtotal, discount: s.discount, total: s.total, paid: s.paid, remaining: s.remaining,
    paymentMethod: s.payment_method, paymentRef: s.payment_ref, prevBalance: s.prev_balance, newBalance: s.new_balance, note: s.note, cashier: s.cashier,
    cancelledAt: s.cancelled_at, cancelReason: s.cancel_reason, ...(canCost ? { cogs: s.cogs, grossProfit: s.total - s.cogs } : {}),
  };
}

function listSales(db, { from, to, search, status, customerId, limit = 100, offset = 0 } = {}) {
  const where = []; const p = [];
  if (from) { where.push('s.sale_date >= ?'); p.push(from); }
  if (to) { where.push('s.sale_date <= ?'); p.push(to); }
  if (status === 'posted' || status === 'cancelled') { where.push('s.status = ?'); p.push(status); }
  if (customerId) { where.push('s.customer_id = ?'); p.push(Number(customerId)); }
  if (search) { const q = `%${String(search).trim()}%`; where.push('(s.invoice_no LIKE ? OR c.name LIKE ? OR c.phone LIKE ?)'); p.push(q, q, q); }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const lim = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500); const off = Math.max(parseInt(offset, 10) || 0, 0);
  const rows = db.all(`SELECT s.id, s.invoice_no AS invoiceNo, s.sale_date AS date, s.sale_ts AS timestamp, s.bill_type AS billType, s.total, s.paid, s.remaining, s.payment_method AS paymentMethod, s.status,
                              c.name AS customerName, c.phone AS customerPhone, c.is_system AS walkIn
                         FROM sales s JOIN customers c ON c.id = s.customer_id ${w} ORDER BY s.id DESC LIMIT ? OFFSET ?`, ...p, lim, off).map((r) => ({ ...r, walkIn: !!r.walkIn }));
  const agg = db.get(`SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN s.status='posted' THEN s.total END),0) total FROM sales s JOIN customers c ON c.id = s.customer_id ${w}`, ...p);
  return { rows, count: agg.n, postedTotal: agg.total };
}

module.exports = { createSale, cancelSale, getSale, listSales, MAX_LINES };
