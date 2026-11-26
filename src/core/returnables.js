'use strict';
const { bad, notFound } = require('./errors');
const { audit } = require('./audit');
const dates = require('./dates');

function summary(db) {
  // Crate tracking is retired. Keep legacy rows in the database for old bills/audit history,
  // but all current balances and new movements are empty-bottle-only.
  return db.all(`SELECT 'bottle' AS itemType,
    COALESCE(SUM(CASE WHEN action IN ('given','opening') THEN quantity ELSE -quantity END),0) AS customerOutstanding,
    COALESCE(SUM(CASE WHEN action='returned' THEN quantity ELSE 0 END),0) AS totalReturned,
    COALESCE(SUM(CASE WHEN action='given' THEN quantity ELSE 0 END),0) AS totalGiven
    FROM returnable_movements WHERE item_type='bottle'`);
}
function list(db, { customerId, search, limit = 300 } = {}) {
  const params = []; let where = '1=1';
  if (customerId) { where += ' AND c.id=?'; params.push(Number(customerId)); }
  if (search) { where += ' AND (c.name LIKE ? OR c.phone LIKE ?)'; params.push(`%${String(search).slice(0,80)}%`, `%${String(search).slice(0,80)}%`); }
  const customers = db.all(`SELECT c.id,c.name,c.phone,
    COALESCE(SUM(CASE WHEN m.item_type='bottle' THEN CASE WHEN m.action IN ('given','opening') THEN m.quantity ELSE -m.quantity END ELSE 0 END),0) AS bottleBalance
    FROM customers c LEFT JOIN returnable_movements m ON m.customer_id=c.id AND m.item_type='bottle'
    WHERE ${where} AND c.is_system=0 GROUP BY c.id ORDER BY c.name COLLATE NOCASE LIMIT ?`, ...params, Math.max(1, Math.min(1000, Number(limit)||300)));
  const movements = db.all(`SELECT m.*,c.name AS customerName,c.phone FROM returnable_movements m JOIN customers c ON c.id=m.customer_id WHERE m.item_type='bottle' ${customerId ? 'AND m.customer_id=?' : ''} ORDER BY m.id DESC LIMIT 300`, ...(customerId ? [Number(customerId)] : []));
  return { customers, movements, summary: summary(db) };
}
function record(db, user, input = {}) {
  const customerId = Number(input.customerId), qty = Number(input.quantity);
  if (!Number.isSafeInteger(customerId) || customerId <= 0) throw bad('Choose a customer.');
  const customer = db.get('SELECT id,name FROM customers WHERE id=? AND is_system=0 AND is_active=1', customerId);
  if (!customer) throw notFound('Customer not found or inactive.');
  const itemType = input.itemType === 'bottle' ? 'bottle' : null;
  const action = ['given','returned','opening'].includes(input.action) ? input.action : null;
  if (!itemType || !action) throw bad('Only empty-bottle movements are supported. Crate tracking has been removed.');
  if (!Number.isSafeInteger(qty) || qty < 1 || qty > 1000000) throw bad('Quantity must be a whole number between 1 and 1,000,000.');
  const date = String(input.date || dates.today());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw bad('Choose a valid date.');
  const note = String(input.note || '').trim().slice(0,200);
  return db.tx(() => {
    const no = `EM-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2,7).toUpperCase()}`;
    const r = db.run(`INSERT INTO returnable_movements(movement_no,customer_id,item_type,action,quantity,movement_date,note,created_by)
      VALUES (?,?,?,?,?,?,?,?)`, no, customerId, itemType, action, qty, date, note, user?.id || null);
    audit(db, user, 'returnables.recorded', 'returnable_movement', r.lastInsertRowid, { customerId, itemType, action, quantity: qty });
    const row = db.get(`SELECT COALESCE(SUM(CASE WHEN action IN ('given','opening') THEN quantity ELSE -quantity END),0) balance FROM returnable_movements WHERE customer_id=? AND item_type=?`, customerId, itemType);
    return { id: r.lastInsertRowid, movementNo: no, customerName: customer.name, itemType, action, quantity: qty, balance: row.balance };
  });
}

function recordForSale(db, user, saleId, customerId, invoiceNo, input, date) {
  const entries = [
    ['bottle', 'given', input.emptyBottlesGiven], ['bottle', 'returned', input.emptyBottlesReturned],
  ].map(([itemType, action, raw]) => {
    const qty = raw == null || raw === '' ? 0 : Number(raw);
    if (!Number.isSafeInteger(qty) || qty < 0 || qty > 1000000) throw bad('Empty-bottle quantities must be whole numbers from 0 to 1,000,000.');
    return { itemType, action, qty };
  }).filter(x => x.qty > 0);
  if (!entries.length) return [];
  for (const x of entries) {
    const no = `EM-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2,7).toUpperCase()}`;
    const id = db.run(`INSERT INTO returnable_movements(movement_no,customer_id,sale_id,item_type,action,quantity,movement_date,note,created_by)
      VALUES (?,?,?,?,?,?,?,?,?)`, no, customerId, saleId, x.itemType, x.action, x.qty, date, `Bill ${invoiceNo}`, user?.id || null).lastInsertRowid;
    audit(db, user, 'returnables.recorded_on_bill', 'returnable_movement', id, { saleId, customerId, ...x });
  }
  return getSaleMovements(db, saleId);
}
function getSaleMovements(db, saleId) {
  return db.all(`SELECT id,movement_no AS movementNo,item_type AS itemType,action,quantity FROM returnable_movements WHERE sale_id=? AND reversal_of IS NULL ORDER BY id`, saleId);
}
function reverseSaleMovements(db, user, saleId, invoiceNo, date) {
  const rows = db.all(`SELECT * FROM returnable_movements WHERE sale_id=? AND reversal_of IS NULL ORDER BY id`, saleId);
  for (const row of rows) {
    const already = db.get('SELECT id FROM returnable_movements WHERE reversal_of=?', row.id);
    if (already) continue;
    const no = `EM-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2,7).toUpperCase()}`;
    const action = row.action === 'given' || row.action === 'opening' ? 'returned' : 'given';
    const id = db.run(`INSERT INTO returnable_movements(movement_no,customer_id,sale_id,reversal_of,item_type,action,quantity,movement_date,note,created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, no, row.customer_id, saleId, row.id, row.item_type, action, row.quantity, date, `Reversal of ${invoiceNo} (${row.movement_no})`, user?.id || null).lastInsertRowid;
    audit(db, user, 'returnables.bill_reversed', 'returnable_movement', id, { saleId, originalMovementId: row.id, quantity: row.quantity });
  }
}

module.exports = { summary, list, record, recordForSale, getSaleMovements, reverseSaleMovements };
