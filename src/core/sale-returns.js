'use strict';
/**
 * Partial sales returns: some goods come back from a bill that stays on record.
 * One return is ONE transaction: stock goes back in at the cost it left at, revenue is reversed at the net value
 * (after the bill's discount, in the same proportion), and the customer's balance goes down. Walk-in customers
 * are refunded in cash.
 */
const { bad, notFound } = require('./errors');
const { audit } = require('./audit');
const { nextNumber } = require('./sequences');
const journal = require('./journal');
const products = require('./products');
const sync = require('./sync');
const dates = require('./dates');

/** round(a * b / c) with exact integers (BigInt), half up. Avoids float error on large rupee amounts. */
function mulDivRound(a, b, c) { const A = BigInt(a), B = BigInt(b), C = BigInt(c); return Number((A * B * 2n + C) / (2n * C)); }

function createReturn(db, user, input) {
  const key = String(input.idempotencyKey || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(key)) throw bad('Missing request id. Please try again.');
  const reason = String(input.reason ?? '').trim().replace(/\s+/g, ' ');
  if (reason.length < 3) throw bad('Please write why the goods are coming back.', { reason: true });
  if (!Array.isArray(input.items) || !input.items.length) throw bad('Choose the items and quantities to return.');
  if (input.items.length > 100) throw bad('At most 100 lines.');
  return db.tx(() => {
    const dup = db.get('SELECT id, return_no FROM sale_returns WHERE idempotency_key = ?', key);
    if (dup) return { id: dup.id, returnNo: dup.return_no, duplicate: true };
    const s = db.get('SELECT * FROM sales WHERE id = ?', Number(input.saleId));
    if (!s) throw notFound('Bill not found.');
    if (s.status !== 'posted') throw bad('Only an active bill can have items returned.');
    const customer = db.get('SELECT * FROM customers WHERE id = ?', s.customer_id);
    const seen = new Set(); const lines = []; let gross = 0, cost = 0;
    input.items.forEach((it, idx) => {
      const n = idx + 1;
      const item = db.get('SELECT * FROM sale_items WHERE id = ? AND sale_id = ?', Number(it.saleItemId), s.id);
      if (!item) throw bad(`Line ${n}: that item is not on this bill.`);
      if (seen.has(item.id)) throw bad(`Line ${n}: ${item.product_name} is listed twice.`);
      seen.add(item.id);
      const qty = typeof it.qty === 'string' && /^\d+$/.test(it.qty.trim()) ? Number(it.qty.trim()) : it.qty;
      if (!Number.isInteger(qty) || qty < 1) throw bad(`Line ${n}: quantity must be a whole number of at least 1.`);
      const alreadyBottles = db.get('SELECT COALESCE(SUM(bottles),0) b FROM sale_return_items WHERE sale_item_id = ?', item.id).b;
      const bottles = qty * item.unit_size;
      if (bottles > item.bottles - alreadyBottles) {
        const left = (item.bottles - alreadyBottles) / item.unit_size;
        throw bad(`Line ${n}: only ${left} ${item.unit}${left === 1 ? '' : 's'} of ${item.product_name} can still be returned.`);
      }
      const value = qty * item.unit_price; const lc = bottles * item.cost_per_bottle;
      gross += value; cost += lc; lines.push({ item, qty, bottles, value, lc });
    });
    if (gross <= 0) throw bad('The returned items have no value.');
    const net = mulDivRound(gross, s.total, s.subtotal);
    if (net <= 0 || net > s.total) throw bad('The return value is not valid.');
    const isWalkIn = !!customer.is_system; const refund = isWalkIn ? net : 0;
    const returnNo = nextNumber(db, 'sale_return'); const date = dates.today();
    const rid = db.run(`INSERT INTO sale_returns(return_no,sale_id,return_date,gross_value,net_value,cost_value,refund,reason,idempotency_key,created_by)
                        VALUES (?,?,?,?,?,?,?,?,?,?)`, returnNo, s.id, date, gross, net, cost, refund, reason, key, user.id).lastInsertRowid;
    for (const l of lines) db.run('INSERT INTO sale_return_items(return_id,sale_item_id,bottles,line_value,line_cost) VALUES (?,?,?,?,?)', rid, l.item.id, l.bottles, l.value, l.lc);

    // accounts: revenue reversed at net value; cost goes back to inventory; the other side is the customer or cash
    const rev = s.bill_type === 'wholesale' ? '4010' : '4000';
    const jl = [{ account: rev, debit: net }];
    if (isWalkIn) jl.push({ account: '1000', credit: net });
    else jl.push({ account: '1100', credit: net, partyType: 'customer', partyId: s.customer_id });
    if (cost > 0) jl.push({ account: '1200', debit: cost }, { account: '5000', credit: cost });
    const je = journal.postEntry(db, { date, description: `Return ${returnNo} on bill ${s.invoice_no}`, lines: jl, sourceType: 'sale_return', sourceId: rid, idempotencyKey: 'sale_return:' + key, userId: user.id });
    db.run('UPDATE sale_returns SET journal_entry_id = ? WHERE id = ?', je.id, rid);

    for (const l of lines) products.applyStock(db, { productId: l.item.product_id, change: l.bottles, type: 'sale_return', refType: 'return', refId: returnNo,
      note: `Return ${returnNo} on bill ${s.invoice_no}: ${reason}`, userId: user.id, unitCost: l.item.cost_per_bottle });
    sync.touch(db, 'sale', s.id); if (!isWalkIn) sync.touch(db, 'customer', s.customer_id);
    audit(db, user, 'sale.returned', 'sale', s.id, { returnNo, net, refund, lines: lines.length });
    return { id: rid, returnNo, net, refund, duplicate: false };
  });
}
module.exports = { createReturn, mulDivRound };
