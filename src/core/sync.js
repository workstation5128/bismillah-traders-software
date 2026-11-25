'use strict';
/**
 * One-way copy of the shop's records into the owner's Google Sheet. The computer stays the master:
 *  - changes are queued in the database first (so nothing is lost offline) and sent later;
 *  - each record is sent as its LATEST state with a stable id, so sending twice is harmless;
 *  - nothing is ever read back, so there are no conflicts.
 */
const settings = require('./settings');
const { bad } = require('./errors');

const R = (p) => (Number.isInteger(p) ? p / 100 : '');
const pad = (n) => String(n).padStart(2, '0');
const local = (iso) => { if (!iso) return ''; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

const ENTITIES = {
  sale: { sheet: 'Bills', ids: 'SELECT id FROM sales', columns: ['id', 'invoice', 'date', 'time', 'customer', 'phone', 'type', 'subtotal', 'discount', 'total', 'paid', 'remaining', 'payment', 'status', 'items'],
    build(db, id) { const s = require('./sales').getSale(db, id, { canCost: false });
      return { id: s.id, invoice: s.invoiceNo, date: s.date, time: local(s.timestamp), customer: s.customer.isWalkIn ? 'Walk-in' : s.customer.name, phone: s.customer.phone, type: s.billType, subtotal: R(s.subtotal), discount: R(s.discount), total: R(s.total), paid: R(s.paid), remaining: R(s.remaining), payment: s.paymentMethod, status: s.status,
        items: s.items.map((i) => `${i.name} - ${i.unitQty} ${i.unit} x ${i.unitPrice / 100}`).join('; ') }; } },
  purchase: { sheet: 'Purchases', ids: 'SELECT id FROM purchases', columns: ['id', 'number', 'date', 'type', 'supplier', 'supplier_invoice', 'total', 'paid', 'remaining', 'payment', 'status', 'items'],
    build(db, id) { const p = require('./purchases').get(db, id);
      return { id: p.id, number: p.purchaseNo, date: p.date, type: p.kind, supplier: p.supplier.name, supplier_invoice: p.supplierInvoiceNo, total: R(p.subtotal), paid: R(p.paid), remaining: R(p.remaining), payment: p.paymentMethod, status: p.status, items: p.items.map((i) => `${i.name} - ${i.unitQty} ${i.unit} @ ${i.costPerBottle / 100}/bottle`).join('; ') }; } },
  expense: { sheet: 'Expenses', ids: 'SELECT id FROM expenses', columns: ['id', 'voucher', 'date', 'category', 'description', 'amount', 'method', 'reference', 'status'],
    build(db, id) { const x = db.get(`SELECT x.*, c.name AS category FROM expenses x JOIN expense_categories c ON c.id = x.category_id WHERE x.id = ?`, id); if (!x) return null;
      return { id: x.id, voucher: x.voucher_no, date: x.expense_date, category: x.category, description: x.description, amount: R(x.amount), method: x.method, reference: x.reference || '', status: x.status }; } },
  voucher: { sheet: 'Payments', ids: 'SELECT id FROM party_vouchers', columns: ['id', 'voucher', 'date', 'type', 'party', 'amount', 'method', 'reference', 'note', 'status'],
    build(db, id) { const v = db.get('SELECT * FROM party_vouchers WHERE id = ?', id); if (!v) return null;
      const who = db.get(`SELECT name FROM ${v.party_type === 'customer' ? 'customers' : 'suppliers'} WHERE id = ?`, v.party_id)?.name || '';
      return { id: v.id, voucher: v.voucher_no, date: v.entry_date, type: v.kind === 'adjustment' ? `adjustment (${v.direction})` : (v.party_type === 'customer' ? 'received from customer' : 'paid to supplier'), party: who, amount: R(v.amount), method: v.method || '', reference: v.reference || '', note: v.note || '', status: v.status }; } },
  money: { sheet: 'Bank and cash', ids: 'SELECT id FROM money_transactions', columns: ['id', 'voucher', 'date', 'kind', 'from', 'to', 'amount', 'reference', 'note', 'status'],
    build(db, id) { const t = db.get('SELECT * FROM money_transactions WHERE id = ?', id); if (!t) return null; const nm = (c) => (c ? db.get('SELECT name FROM accounts WHERE code = ?', c)?.name || c : '');
      return { id: t.id, voucher: t.voucher_no, date: t.entry_date, kind: t.kind, from: nm(t.from_code), to: nm(t.to_code), amount: R(t.amount), reference: t.reference || '', note: t.note || '', status: t.status }; } },
  genvoucher: { sheet: 'Vouchers', ids: 'SELECT id FROM gen_vouchers', columns: ['id', 'voucher', 'date', 'kind', 'description', 'amount', 'reference', 'status'],
    build(db, id) { const g = db.get('SELECT * FROM gen_vouchers WHERE id = ?', id); if (!g) return null; return { id: g.id, voucher: g.voucher_no, date: g.entry_date, kind: g.kind, description: g.description, amount: R(g.amount), reference: g.reference || '', status: g.status }; } },
  customer: { sheet: 'Customers', ids: 'SELECT id FROM customers WHERE is_system = 0', columns: ['id', 'name', 'phone', 'address', 'balance', 'status'],
    build(db, id) { const c = require('./parties').get(db, 'customer', id); return { id: c.id, name: c.name, phone: c.phone, address: c.address, balance: R(c.balance), status: c.isActive ? 'active' : 'disabled' }; } },
  supplier: { sheet: 'Suppliers', ids: 'SELECT id FROM suppliers', columns: ['id', 'name', 'phone', 'address', 'you_owe', 'status'],
    build(db, id) { const c = require('./parties').get(db, 'supplier', id); return { id: c.id, name: c.name, phone: c.phone, address: c.address, you_owe: R(c.balance), status: c.isActive ? 'active' : 'disabled' }; } },
  product: { sheet: 'Products', ids: 'SELECT id FROM products', columns: ['id', 'name', 'brand', 'size', 'category', 'stock_bottles', 'stock', 'cost', 'retail', 'wholesale', 'stock_value', 'status'],
    build(db, id) { const p = require('./products').getProduct(db, id, true).product; return { id: p.id, name: p.name, brand: p.brand, size: p.size, category: p.category, stock_bottles: p.stockQty, stock: p.stockText, cost: R(p.costPrice), retail: R(p.retailPrice), wholesale: R(p.wholesalePrice), stock_value: R(p.stockQty * p.costPrice), status: p.isActive ? 'active' : 'inactive' }; } },
};

const ALLOW_LOCAL = () => process.env.BT_ALLOW_LOCAL_SYNC === '1';
function validUrl(u) { return u === '' || /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(u) || (ALLOW_LOCAL() && /^http:\/\/127\.0\.0\.1:\d+\//.test(u)); }
const enabled = (db) => settings.get(db, 'sheets_enabled', '0') === '1' && settings.get(db, 'sheets_url', '') !== '';

/** Remember that a record changed. Does nothing unless Google Sheets is switched on. Never throws. */
function touch(db, entity, id) {
  try { if (id == null || !enabled(db)) return; db.run(`INSERT INTO sync_outbox(entity,entity_id) VALUES (?,?) ON CONFLICT(entity,entity_id) DO UPDATE SET queued_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), attempts = 0`, entity, Number(id)); } catch (_) { /* never break a sale */ }
}
const setKV = (db, k, v) => db.run(`INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`, k, String(v));

async function post(db, body, fetchImpl) {
  const url = settings.get(db, 'sheets_url', ''); if (!url) throw new Error('No Google Sheets link is set.');
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 25000);
  try {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ token: settings.get(db, 'sheets_token', ''), ...body }), signal: ctl.signal, redirect: 'follow' });
    const text = await res.text(); let j; try { j = JSON.parse(text); } catch { throw new Error(res.ok ? 'Google did not answer in the expected way. Check the link and that the script is deployed for "Anyone".' : `Google answered with an error (${res.status}).`); }
    if (!j.ok) throw new Error(j.error || 'Google refused the data.'); return j;
  } catch (e) { throw new Error(e.name === 'AbortError' ? 'Google did not answer in time (no internet?).' : String(e.message || e)); }
  finally { clearTimeout(timer); }
}

async function test(db, fetchImpl = fetch) { try { const r = await post(db, { action: 'ping' }, fetchImpl); return { ok: r.app === 'bt-pos-sheets', error: r.app === 'bt-pos-sheets' ? null : 'This link is not the Bismillah Traders script.' }; } catch (e) { return { ok: false, error: e.message }; } }

/** Send queued records. Returns { sent, pending, error }. Failures keep everything queued for the next try. */
async function flush(db, { fetchImpl = fetch, force = false, now = Date.now(), batch = 100, maxBatches = 10 } = {}) {
  if (!enabled(db)) return { sent: 0, pending: 0, skipped: 'off' };
  const nextTry = Number(settings.get(db, 'sheets_next_try_at', '0')); if (!force && nextTry > now) return { sent: 0, pending: pendingCount(db), skipped: 'waiting' };
  let sent = 0;
  for (let b = 0; b < maxBatches; b++) {
    const rows = db.all('SELECT entity, entity_id, queued_at FROM sync_outbox ORDER BY queued_at LIMIT ?', batch); if (!rows.length) break;
    const sheets = {}; const sentKeys = [];
    for (const r of rows) {
      const def = ENTITIES[r.entity]; let row = null; try { row = def ? def.build(db, r.entity_id) : null; } catch (_) { row = null; }
      if (row) { (sheets[def.sheet] ||= { columns: def.columns, rows: [] }).rows.push(row); }
      sentKeys.push(r);
    }
    try { if (Object.keys(sheets).length) await post(db, { action: 'upsert', sheets }, fetchImpl); }
    catch (e) {
      const attempts = Math.max(...rows.map((r) => 1 + (db.get('SELECT attempts a FROM sync_outbox WHERE entity=? AND entity_id=?', r.entity, r.entity_id)?.a || 0)));
      db.tx(() => { for (const r of rows) db.run('UPDATE sync_outbox SET attempts = attempts + 1 WHERE entity = ? AND entity_id = ?', r.entity, r.entity_id); setKV(db, 'sheets_last_error', e.message); setKV(db, 'sheets_next_try_at', now + Math.min(30, attempts) * 60000); });
      return { sent, pending: pendingCount(db), error: e.message };
    }
    // delete only what we sent: a record changed meanwhile was re-queued with a newer time and stays
    db.tx(() => { for (const r of sentKeys) db.run('DELETE FROM sync_outbox WHERE entity = ? AND entity_id = ? AND queued_at = ?', r.entity, r.entity_id, r.queued_at); setKV(db, 'sheets_last_ok_at', new Date(now).toISOString()); setKV(db, 'sheets_last_error', ''); setKV(db, 'sheets_next_try_at', 0); });
    sent += rows.length;
  }
  return { sent, pending: pendingCount(db) };
}
const pendingCount = (db) => db.get('SELECT COUNT(*) n FROM sync_outbox').n;
/** Queue every record (first-time upload, or "send everything again"). */
function queueAll(db) { let n = 0; db.tx(() => { for (const [entity, def] of Object.entries(ENTITIES)) for (const r of db.all(def.ids)) { touch(db, entity, r.id); n++; } }); return n; }
function status(db) {
  return { enabled: settings.get(db, 'sheets_enabled', '0') === '1', hasUrl: !!settings.get(db, 'sheets_url', ''), pending: pendingCount(db), lastOkAt: settings.get(db, 'sheets_last_ok_at', '') || null, lastError: settings.get(db, 'sheets_last_error', '') || null };
}
module.exports = { ENTITIES, validUrl, touch, flush, queueAll, test, status, enabled, pendingCount };
