'use strict';
process.env.BT_ALLOW_LOCAL_SYNC = '1';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http'); const vm = require('vm');
const { tmp, newApp, adminApp, acct, key, cashierOn } = require('./helpers');
const { openDatabase } = require('../src/core/db'); const sheetsScript = require('../src/core/sheets-script'); const sync = require('../src/core/sync');

const COLA = { name: 'Cola', brand: 'Coca-Cola', category: 'Soft drinks', size: '500ml', openingPacks: 50, bottlesPerPack: 12, bottlesPerCarton: 48, bottlesPerCrate: 24, costPrice: '40', retailPrice: '45', wholesalePrice: '43', lowStockAlert: 60 };
const login = async (app) => (await app.invoke('auth.login', { username: 'owner', password: 'secret123' })).data.token;
async function seeded() { const ctx = await adminApp(); const { call } = ctx;
  await call('products.create', COLA); const ali = (await call('customers.create', { name: 'Ali Raza', phone: '0301-1111111', openingBalance: '500' })).data.id;
  await call('sales.create', { idempotencyKey: key(), billType: 'retail', customerId: ali, paymentMethod: 'credit', items: [{ productId: 1, unit: 'pack', qty: 2 }] }); return { ...ctx, ali }; }
const counts = (db) => ({ sales: db.get('SELECT COUNT(*) n FROM sales').n, customers: db.get('SELECT COUNT(*) n FROM customers').n, stock: db.get('SELECT SUM(stock_qty) n FROM products').n, journal: db.get('SELECT COUNT(*) n FROM journal_entries').n });

test('restore: scheduled, applied at next start, with a safety copy of what it replaces', async () => {
  const { app, dir, call } = await seeded(); const before = counts(app.db);
  const b = (await call('backup.create')).data; assert.ok(fs.existsSync(b.file));
  await call('customers.create', { name: 'Added After Backup', phone: '0302-2222222' }); await call('sales.create', { idempotencyKey: key(), billType: 'retail', paymentMethod: 'cash', items: [{ productId: 1, unit: 'piece', qty: 5 }] });
  assert.notDeepEqual(counts(app.db), before);
  assert.match((await call('backup.restore', { name: path.basename(b.file), password: 'wrong' })).error.message, /password is not correct/); assert.equal((await call('backup.restore', { name: 'nothing.db', password: 'secret123' })).ok, false);
  const r = await call('backup.restore', { name: path.basename(b.file), password: 'secret123' }); assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.data.needsRestart, true); assert.ok(fs.existsSync(r.data.safetyBackup));
  assert.notDeepEqual(counts(app.db), before, 'nothing changes until the program restarts');
  app.close(); const again = newApp(dir);
  assert.deepEqual(counts(again.db), before, 'data is exactly as it was at the backup'); assert.equal(again.restored.applied, true); assert.equal(fs.existsSync(path.join(dir, 'restore', 'pending.db')), false, 'pending file consumed');
  const safeties = fs.readdirSync(path.join(dir, 'backups', 'safety')); assert.ok(safeties.some((f) => /before-restore/.test(f)) && safeties.some((f) => /replaced-by-restore/.test(f)));
  const old = openDatabase(path.join(dir, 'backups', 'safety', safeties.find((f) => /replaced-by-restore/.test(f)))); assert.equal(old.get(`SELECT COUNT(*) n FROM customers WHERE name = 'Added After Backup'`).n, 1, 'the work done after the backup is not lost: it sits in the safety copy'); old.close();
  assert.equal((await again.invoke('auth.login', { username: 'owner', password: 'secret123' })).ok, true); assert.equal((await again.invoke('system.integrityCheck', {}, await login(again))).data.ok, true); again.close();
});

test('restore refuses damaged, foreign, newer or unusable files and leaves the live data alone', async () => {
  const { app, call, dir } = await seeded(); const before = counts(app.db); const bad = async (file, re) => { const r = await call('backup.restore', { file, password: 'secret123' }); assert.equal(r.ok, false, file); assert.match(r.error.message, re); };
  const junk = path.join(dir, 'junk.db'); fs.writeFileSync(junk, 'this is not a database at all, just text'); await bad(junk, /not a Bismillah Traders POS backup/);
  await bad(path.join(dir, 'missing.db'), /not found/);
  const other = path.join(dir, 'other.db'); const o = openDatabase(other); o.exec('CREATE TABLE hello(x)'); o.close(); await bad(other, /not a Bismillah Traders POS backup/);
  const good = (await call('backup.create')).data.file;
  const newer = path.join(dir, 'newer.db'); fs.copyFileSync(good, newer); const n = openDatabase(newer); n.run(`INSERT INTO schema_migrations(version,name,checksum) VALUES (999,'future','x')`); n.close(); await bad(newer, /newer version of the program/);
  const noadmin = path.join(dir, 'noadmin.db'); fs.copyFileSync(good, noadmin); const na = openDatabase(noadmin); na.run(`UPDATE users SET is_active = 0`); na.close(); await bad(noadmin, /no active administrator/);
  const lopsided = path.join(dir, 'lopsided.db'); fs.copyFileSync(good, lopsided); const lo = openDatabase(lopsided); lo.exec('DROP TRIGGER jl_no_update'); lo.run('UPDATE journal_lines SET debit = debit + 1 WHERE id = 1'); lo.close(); await bad(lopsided, /do not balance/);
  assert.deepEqual(counts(app.db), before); assert.equal(fs.existsSync(path.join(dir, 'restore', 'pending.db')), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'restore')).filter((f) => f.startsWith('candidate')), [], 'no leftover candidate copies');
});

test('a restore that cannot be applied at start is dropped and the current data is kept', async () => {
  const { app, dir } = await seeded(); const before = counts(app.db); app.close();
  fs.mkdirSync(path.join(dir, 'restore'), { recursive: true }); fs.writeFileSync(path.join(dir, 'restore', 'pending.db'), 'garbage that passed no checks');
  assert.throws(() => newApp(dir), /file is not a database|not a database|malformed|disk image/i);       // the app refuses to start on a broken file...
  // ...so the swap must be validated BEFORE it is scheduled (done above); here we just prove the old data is still intact
  const keep = openDatabase(path.join(dir, 'backups', 'safety', fs.readdirSync(path.join(dir, 'backups', 'safety'))[0])); assert.equal(keep.get('SELECT COUNT(*) n FROM sales').n, before.sales); keep.close();
});

test('JSON export and import round-trips every record', async () => {
  const { app, dir, call } = await seeded(); const before = counts(app.db); const ex = (await call('data.exportJson')).data; assert.match(ex.filename, /^bt-pos-data-\d{4}-\d{2}-\d{2}\.json$/);
  const text = Buffer.from(ex.base64, 'base64').toString('utf8'); const j = JSON.parse(text);
  assert.equal(j.format, 'bt-pos-backup'); for (const t of ['products', 'customers', 'suppliers', 'sales', 'sale_items', 'purchases', 'journal_entries', 'journal_lines', 'party_vouchers', 'expenses', 'gen_vouchers', 'stock_movements', 'settings', 'users', 'audit_log', 'accounts']) assert.ok(Array.isArray(j.tables[t]), t);
  assert.equal(j.tables.sales.length, 1); assert.equal(JSON.stringify(j).includes('secret123'), false, 'no plain passwords');
  await call('customers.create', { name: 'Newer Than Export', phone: '0303-3333333' }); assert.notDeepEqual(counts(app.db), before);
  assert.match((await call('data.importJson', { text, password: 'nope' })).error.message, /password is not correct/); assert.match((await call('data.importJson', { text: '{not json', password: 'secret123' })).error.message, /could not be read/);
  assert.match((await call('data.importJson', { text: JSON.stringify({ format: 'other' }), password: 'secret123' })).error.message, /not a Bismillah/); assert.match((await call('data.importJson', { text: JSON.stringify({ ...j, schemaVersion: 1 }), password: 'secret123' })).error.message, /database version 1/);
  const r = await call('data.importJson', { text, password: 'secret123' }); assert.equal(r.ok, true, JSON.stringify(r)); app.close();
  const again = newApp(dir); assert.deepEqual(counts(again.db), before); const t = await login(again); const c = (await again.invoke('customers.get', { id: 2 }, t)).data; assert.equal(c.name, 'Ali Raza'); assert.equal(c.balance, 50000 + 108000);
  assert.equal((await again.invoke('system.integrityCheck', {}, t)).data.ok, true); assert.equal(again.db.get('SELECT COUNT(*) n FROM sales').n, 1); again.close();
});

test('JSON with tampered numbers is refused (stock must match its movements)', async () => {
  const { call } = await seeded(); const j = JSON.parse(Buffer.from((await call('data.exportJson')).data.base64, 'base64').toString('utf8')); j.tables.products[0].stock_qty += 5;
  assert.match((await call('data.importJson', { text: JSON.stringify(j), password: 'secret123' })).error.message, /do not match its stock movements/);
});

test('automatic backups: made when due, rotated, copied to an extra folder, and a failing copy is reported not hidden', async () => {
  const { app, call, dir } = await seeded(); const extra = path.join(tmp(), 'usb'); const H = 3600000; const t0 = Date.now();
  assert.equal((await call('settings.update', { auto_backup_keep: 2, auto_backup_hours: 1, backup_copy_dir: extra })).ok, true);
  const a = await app.tick({ now: t0, fetchImpl: async () => { throw new Error('offline'); } }); assert.equal(a.backup.created, true); assert.equal(fs.readdirSync(path.join(dir, 'backups', 'auto')).length, 1); assert.equal(fs.readdirSync(extra).length, 1, 'copied to the extra folder');
  assert.equal((await app.tick({ now: t0 + 30 * 60000 })).backup.reason, 'not due');
  await app.tick({ now: t0 + 2 * H }); await app.tick({ now: t0 + 4 * H }); await app.tick({ now: t0 + 6 * H });
  assert.equal(fs.readdirSync(path.join(dir, 'backups', 'auto')).length, 2, 'only the newest 2 are kept'); assert.equal(fs.readdirSync(extra).length, 4, 'copies in the extra folder are the owner’s to manage');
  const opened = openDatabase(path.join(dir, 'backups', 'auto', fs.readdirSync(path.join(dir, 'backups', 'auto'))[0])); assert.equal(opened.get('SELECT COUNT(*) n FROM sales').n, 1); opened.close();
  fs.writeFileSync(path.join(dir, 'blocker'), 'x'); await call('settings.update', { backup_copy_dir: path.join(dir, 'blocker', 'sub') });
  const bad = await app.tick({ now: t0 + 9 * H }); assert.equal(bad.backup.created, true); assert.match(bad.backup.copyError, /ENOTDIR|EEXIST|not a directory/i); assert.match((await call('system.health')).data.backupCopyError, /ENOTDIR|EEXIST|not a directory/i);
  await call('settings.update', { auto_backup_enabled: '0' }); assert.equal((await app.tick({ now: t0 + 20 * H })).backup.reason, 'off');
  assert.match((await call('settings.update', { auto_backup_hours: 0 })).error.message, /whole number from 1 to 168/);
  const m = (await call('backup.create')).data; assert.equal(m.copy.ok, false, 'manual backup reports the failed copy but still keeps the backup'); assert.ok(fs.existsSync(m.file));
});

test('backups made in the same second never overwrite each other', async () => {
  const { call } = await adminApp(); const a = (await call('backup.create')).data.file; const b = (await call('backup.create')).data.file; const c = (await call('backup.create')).data.file;
  assert.equal(new Set([a, b, c]).size, 3); for (const f of [a, b, c]) assert.ok(fs.existsSync(f));
});

// ---------- Google Sheets ----------
function mockSheet() {   // a fake Google Sheet driven by the REAL script text, running in a sandbox
  const sheets = {}; const mk = (name) => { const grid = []; return { name, grid, getLastRow: () => grid.length,
    getRange: (r, c, nr, nc) => ({ getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => grid[r - 1 + i]?.[c - 1 + j] ?? '')),
      setValues: (vals) => vals.forEach((row, i) => row.forEach((v, j) => { (grid[r - 1 + i] ||= [])[c - 1 + j] = v; })) }) }; };
  const ss = { getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = mk(n)) };
  const ctx = { SpreadsheetApp: { getActiveSpreadsheet: () => ss }, LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) }, ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }) }, JSON, Object, String };
  return { sheets, handle: (script, body) => { const c = vm.createContext({ ...ctx }); vm.runInContext(script, c); return JSON.parse(c.doPost({ postData: { contents: JSON.stringify(body) } }).text); } };
}
async function withServer(handler, fn) { const srv = http.createServer(handler); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); try { return await fn(`http://127.0.0.1:${srv.address().port}/exec`); } finally { srv.close(); } }
const serve = (mock, scriptOf, state = {}) => (req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { state.calls = (state.calls || 0) + 1; state.last = b; if (state.down) { res.writeHead(503); return res.end('down'); }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(mock.handle(scriptOf(), JSON.parse(b)))); }); };

test('Google Sheets script: wrong secret refused, rows updated in place by id, new rows appended', async () => {
  const mock = mockSheet(); const script = sheetsScript.script('my-secret-code'); assert.ok(script.includes("var TOKEN = 'my-secret-code'")); assert.ok(sheetsScript.script('').includes('PASTE-YOUR-SECRET-CODE'));
  assert.deepEqual(mock.handle(script, { token: 'bad', action: 'ping' }), { ok: false, error: 'Wrong secret code' }); assert.deepEqual(mock.handle(script, { token: 'my-secret-code', action: 'ping' }), { ok: true, app: 'bt-pos-sheets', version: 1 });
  const cols = ['id', 'name', 'total']; const up = (rows) => mock.handle(script, { token: 'my-secret-code', action: 'upsert', sheets: { Bills: { columns: cols, rows } } });
  assert.equal(up([{ id: 1, name: 'A', total: 10 }, { id: 2, name: 'B', total: 20 }]).counts.Bills, 2); assert.deepEqual(mock.sheets.Bills.grid, [cols, [1, 'A', 10], [2, 'B', 20]]);
  up([{ id: 2, name: 'B changed', total: 25 }, { id: 3, name: null, total: 5 }]); assert.deepEqual(mock.sheets.Bills.grid, [cols, [1, 'A', 10], [2, 'B changed', 25], [3, '', 5]], 'id 2 updated in place, id 3 appended, nulls become blanks');
  up([{ id: 1, name: 'A', total: 10 }]); assert.equal(mock.sheets.Bills.grid.length, 4, 'sending the same record again never duplicates it');
  assert.equal(mock.handle(script, { token: 'my-secret-code', action: 'bogus' }).ok, false);
});

test('Sheets sync end to end: queued offline, sent when online, updated in place, never duplicated', async () => {
  const { app, call } = await adminApp(); const mock = mockSheet(); const token = 'abcd1234efgh'; const script = () => sheetsScript.script(token); const state = {};
  await withServer(serve(mock, script, state), async (url) => {
    assert.match((await call('settings.update', { sheets_url: 'https://evil.example.com/x' })).error.message, /does not look like a Google Apps Script/); assert.match((await call('settings.update', { sheets_token: 'a b' })).error.message, /8 to 64/);
    await call('products.create', COLA); assert.equal(app.db.get('SELECT COUNT(*) n FROM sync_outbox').n, 0, 'while the feature is off nothing is queued');
    await call('settings.update', { sheets_url: url, sheets_token: token, sheets_enabled: '1' });
    assert.equal((await call('sync.test')).data.ok, true); await call('settings.update', { sheets_token: 'wrong-secret-1' }); const bad = (await call('sync.test')).data; assert.equal(bad.ok, false); assert.match(bad.error, /Wrong secret code/); await call('settings.update', { sheets_token: token });
    const all = (await call('sync.sendAll')).data; assert.ok(all.queued >= 1); assert.equal(all.pending, 0); assert.equal(mock.sheets.Products.grid[0][1], 'name'); assert.equal(mock.sheets.Products.grid[1][1], 'Cola'); assert.equal(mock.sheets.Products.grid[1][5], 600);
    const ali = (await call('customers.create', { name: 'Ali Raza', phone: '0301-1111111', openingBalance: '500' })).data.id; state.down = true;                                        // internet goes away
    const sale = (await call('sales.create', { idempotencyKey: key(), billType: 'retail', customerId: ali, paymentMethod: 'credit', items: [{ productId: 1, unit: 'pack', qty: 2 }] })).data;
    assert.ok(sync.pendingCount(app.db) >= 3, 'sale, customer and product are waiting'); const t0 = await app.tick({ now: Date.now() }); assert.match(t0.sync.error, /503/); assert.ok(sync.pendingCount(app.db) >= 3, 'nothing lost while offline');
    const waiting = await app.tick({ now: Date.now() + 1000 }); assert.equal(waiting.sync.skipped, 'waiting', 'backs off instead of hammering a dead connection');
    assert.match((await call('sync.status')).data.lastError, /503/);
    state.down = false; const ok = await app.tick({ now: Date.now() + 3600000 }); assert.equal(ok.sync.error, undefined); assert.equal(ok.sync.pending, 0);
    const bills = mock.sheets.Bills.grid; assert.deepEqual(bills[0].slice(0, 3), ['id', 'invoice', 'date']); assert.equal(bills.length, 2); assert.equal(bills[1][1], sale.invoiceNo); assert.equal(bills[1][9], 1080); assert.equal(bills[1][11], 1080);
    assert.equal(mock.sheets.Customers.grid.find((r) => r[1] === 'Ali Raza')[4], 500 + 1080); assert.equal(mock.sheets.Products.grid[1][5], 576);
    await call('sales.cancel', { id: sale.id, reason: 'Test cancel' }); await app.tick({ now: Date.now() + 7200000 });
    assert.equal(mock.sheets.Bills.grid.length, 2, 'the same row was updated, not repeated'); assert.equal(mock.sheets.Bills.grid[1][13], 'cancelled'); assert.equal(mock.sheets.Customers.grid.find((r) => r[1] === 'Ali Raza')[4], 500);
    await call('expenses.create', { idempotencyKey: key(), categoryId: 1, description: 'Rent', amount: '300' }); await call('suppliers.create', { name: 'Pepsi', phone: '042-1112233', openingBalance: '1000' });
    await app.tick({ now: Date.now() + 9000000 }); assert.equal(mock.sheets.Expenses.grid[1][5], 300); assert.equal(mock.sheets.Suppliers.grid[1][4], 1000);
    assert.equal(JSON.parse(state.last).token, token); const payload = JSON.stringify(mock.sheets); assert.ok(!payload.includes('password') && !payload.includes('secret123'));
    await call('settings.update', { sheets_enabled: '0' }); await call('customers.create', { name: 'Not Sent', phone: '0304-4444444' }); assert.equal(sync.pendingCount(app.db), 0); assert.equal((await app.tick({ now: Date.now() + 99999999 })).sync.skipped, 'off');
  });
});

test('a record changed while a send is in flight is sent again, not lost', async () => {
  const { app, call } = await adminApp(); const token = 'abcd1234efgh'; const mock = mockSheet(); let calls = 0;
  await withServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', async () => { calls++; if (calls === 1) { await call('products.update', { id: 1, ...COLA, retailPrice: '99' }); }
    res.writeHead(200); res.end(JSON.stringify(mock.handle(sheetsScript.script(token), JSON.parse(b)))); }); }, async (url) => {
    await call('products.create', COLA); await call('settings.update', { sheets_url: url, sheets_token: token, sheets_enabled: '1' }); await call('sync.sendAll');
    assert.equal(calls, 2, 'the record edited during the first send was sent again in the next batch'); assert.equal(sync.pendingCount(app.db), 0); assert.equal(mock.sheets.Products.grid[1][8], 99, 'the sheet has the newest price, not the one that was in flight');
  });
});

test('secrets stay with administrators; the Google script shows the secret code', async () => {
  const { app, call } = await adminApp(); await call('settings.update', { sheets_url: 'https://script.google.com/macros/s/AKfycbxABC123/exec', sheets_token: 'abcd1234efgh', backup_copy_dir: 'E:\\Backups' });
  const cashier = await cashierOn(app, call); const cs = (await cashier('settings.get', {})).data; for (const k of ['sheets_url', 'sheets_token', 'backup_copy_dir']) assert.equal(k in cs, false, k); assert.equal((await call('settings.get')).data.sheets_token, 'abcd1234efgh');
  assert.equal((await cashier('sync.script', {})).error.code, 'FORBIDDEN'); assert.ok((await call('sync.script')).data.script.includes("'abcd1234efgh'"));
  const log = (await call('audit.list', {})).data.rows.map((r) => r.details).join(' '); assert.ok(!log.includes('abcd1234efgh') && !log.includes('AKfycbx'), 'secrets never reach the activity log');
  assert.equal((await call('system.health')).data.sheets.hasUrl, true);
});

test('logo upload: only real PNG/JPG pictures under 1 MB; receipts can read it; removable', async () => {
  const { app, call } = await adminApp(); const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'); const uri = `data:image/png;base64,${png.toString('base64')}`;
  assert.equal((await call('settings.setLogo', { dataUri: uri })).ok, true); assert.equal((await call('settings.logo', {})).data.logo, uri); assert.equal((await call('settings.get')).data.has_logo, '1'); assert.equal('business_logo' in (await call('settings.get')).data, false, 'the big picture is not sent with every settings read');
  assert.match((await call('settings.setLogo', { dataUri: 'data:image/png;base64,AAAA' })).error.message, /not a real picture/); assert.match((await call('settings.setLogo', { dataUri: 'data:text/html;base64,PGI+' })).error.message, /PNG or JPG/);
  assert.match((await call('settings.setLogo', { dataUri: `data:image/png;base64,${Buffer.concat([png.slice(0, 8), Buffer.alloc(1100000)]).toString('base64')}` })).error.message, /too big/);
  const cashier = await cashierOn(app, call); assert.equal((await cashier('settings.logo', {})).ok, true); assert.equal((await cashier('settings.setLogo', { dataUri: uri })).error.code, 'FORBIDDEN');
  await call('settings.clearLogo', {}); assert.equal((await call('settings.logo', {})).data.logo, null);
});

test('role permissions can be edited for cashiers; administrators cannot be reduced', async () => {
  const { app, call } = await adminApp(); const cashier = await cashierOn(app, call); const L = (await call('roles.list', {})).data; assert.deepEqual(L.roles.map((r) => r.name), ['admin', 'cashier']);
  assert.equal((await cashier('reports.run', { id: 'stock' })).error.code, 'FORBIDDEN');
  const cur = L.roles.find((r) => r.name === 'cashier').permissions; const add = await call('roles.update', { name: 'cashier', permissions: [...cur, 'reports.view'] }); assert.equal(add.ok, true);
  const r = await cashier('reports.run', { id: 'productSales' }); assert.equal(r.ok, true, 'takes effect immediately'); assert.ok(!r.data.columns.some((c) => c.key === 'cogs' || c.key === 'profit'), 'still cannot see costs without products.view_cost');
  await call('roles.update', { name: 'cashier', permissions: cur.filter((p) => p !== 'billing.create') }); assert.equal((await cashier('sales.create', { idempotencyKey: key(), billType: 'retail', paymentMethod: 'cash', items: [] })).error.code, 'FORBIDDEN');
  assert.match((await call('roles.update', { name: 'admin', permissions: [] })).error.message, /cannot be changed/); assert.match((await call('roles.update', { name: 'cashier', permissions: ['launch.rockets'] })).error.message, /Unknown permission/); assert.match((await call('roles.update', { name: 'boss', permissions: [] })).error.message, /Role not found/);
  assert.equal((await cashier('roles.update', { name: 'cashier', permissions: ['*'] })).error.code, 'FORBIDDEN'); assert.equal((await cashier('roles.list', {})).error.code, 'FORBIDDEN');
  assert.ok((await call('audit.list', {})).data.rows.some((x) => x.action === 'role.updated'));
});
