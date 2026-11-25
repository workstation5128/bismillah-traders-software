'use strict';
/** Monthly closing: a saved snapshot, a lock on the month, and a controlled way to reopen it. */
const { bad, conflict, denied } = require('./errors');
const { audit } = require('./audit');
const dates = require('./dates');
const reports = require('./reports');

const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m));
const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

function snapshot(db, month) {
  const { from, to } = dates.range('month', month);
  return { month, from, to, profitLoss: reports.profitLoss(db, { from, to }), balances: reports.balances(db, to) };
}
function close(db, user, month) {
  if (!isMonth(month)) throw bad('Choose a valid month.');
  if (month >= dates.today().slice(0, 7)) throw bad('A month can only be closed after it has ended.');
  return db.tx(() => {
    if (db.get(`SELECT 1 x FROM month_closings WHERE month = ? AND status = 'closed'`, month)) throw conflict(`${month} is already closed.`);
    const snap = snapshot(db, month);
    const id = db.run('INSERT INTO month_closings(month,status,snapshot,closed_by) VALUES (?,?,?,?)', month, 'closed', JSON.stringify(snap), user.id).lastInsertRowid;
    audit(db, user, 'month.closed', 'month', month, { netProfit: snap.profitLoss.netProfit }); return { id, snapshot: snap };
  });
}
/** Reopening needs the administrator's own password again and a written reason. */
function reopen(db, user, month, reason, passwordOk) {
  const why = String(reason ?? '').trim(); if (why.length < 5) throw bad('Please write the reason for reopening (at least 5 characters).', { reason: true });
  if (!passwordOk) throw bad('Your password is not correct.', { password: true });
  return db.tx(() => {
    const c = db.get(`SELECT * FROM month_closings WHERE month = ? AND status = 'closed'`, month); if (!c) throw bad(`${month} is not closed.`);
    db.run(`UPDATE month_closings SET status='reopened', reopened_at=${NOW}, reopened_by=?, reopen_reason=? WHERE id = ?`, user.id, why, c.id);
    audit(db, user, 'month.reopened', 'month', month, { reason: why }); return { month };
  });
}
function list(db) {
  return db.all(`SELECT c.id, c.month, c.status, c.closed_at AS closedAt, u.display_name AS closedBy, c.reopened_at AS reopenedAt, c.reopen_reason AS reopenReason, c.snapshot FROM month_closings c LEFT JOIN users u ON u.id = c.closed_by ORDER BY c.month DESC, c.id DESC`)
    .map((r) => ({ ...r, snapshot: JSON.parse(r.snapshot) }));
}
module.exports = { close, reopen, list, snapshot, isMonth };
