'use strict';
process.env.BT_SQLITE_DRIVER = process.env.BT_SQLITE_DRIVER || 'node';
const fs = require('fs'); const os = require('os'); const path = require('path');
const { createApp } = require('../src/ipc/registry');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bt-test-'));
function newApp(dir) { return createApp({ dataDir: dir || tmp(), version: 'test' }); }
async function adminApp() {
  const dir = tmp(); const app = newApp(dir);
  const r = await app.invoke('auth.setup', { businessName: 'Bismillah Traders', displayName: 'Owner', username: 'owner', password: 'secret123' });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { app, dir, token: r.data.token, call: (ch, p) => app.invoke(ch, p, r.data.token) };
}
module.exports = { tmp, newApp, adminApp };

/** A signed-in cashier (limited role) on an existing app. */
async function cashierOn(app, call, username = 'ali') {
  await call('users.create', { username, displayName: 'Ali', role: 'cashier', password: 'temp1234' });
  const t = (await app.invoke('auth.login', { username, password: 'temp1234' })).data.token;
  await app.invoke('auth.changePassword', { currentPassword: 'temp1234', newPassword: 'ali-secret' }, t);
  return (ch, p) => app.invoke(ch, p, t);
}
/** Debit/credit totals of one account code. */
function acct(db, code) {
  const r = db.get(`SELECT COALESCE(SUM(l.debit),0) d, COALESCE(SUM(l.credit),0) c FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = ?`, code);
  return { ...r, net: r.d - r.c };
}
let n = 0; const key = () => `test-key-${++n}-${Math.random().toString(36).slice(2, 10)}`;
module.exports.cashierOn = cashierOn; module.exports.acct = acct; module.exports.key = key;
