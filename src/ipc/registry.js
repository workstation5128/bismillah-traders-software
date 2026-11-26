'use strict';
/**
 * The app's entire back-end API. Electron's main process and the dev/test server both call invoke().
 * The renderer never touches the database directly.
 *
 * Every channel declares who may call it:
 *   auth: false         -> public (login screens)
 *   perm: undefined     -> any signed-in user
 *   perm: 'users.manage'-> signed-in user whose role has that permission
 */
const path = require('path');
const { openDatabase } = require('../core/db');
const { migrate } = require('../core/migrate');
const migrations = require('../core/migrations');
const settings = require('../core/settings');
const authLib = require('../core/auth');
const { audit, logError, listAudit } = require('../core/audit');
const { AppError, bad, denied } = require('../core/errors');
const { PERMISSIONS } = require('../core/permissions');
const system = require('../core/system');
const backup = require('../core/backup');
const products = require('../core/products');
const parties = require('../core/parties');
const sales = require('../core/sales');
const saleReturns = require('../core/sale-returns');
const returnables = require('../core/returnables');
const metrics = require('../core/metrics');
const purchases = require('../core/purchases');
const treasury = require('../core/treasury');
const expenses = require('../core/expenses');
const vouchers = require('../core/vouchers');
const reports = require('../core/reports');
const closing = require('../core/closing');
const dataio = require('../core/dataio');
const autobackup = require('../core/autobackup');
const sync = require('../core/sync');
const sheetsScript = require('../core/sheets-script');
const fs = require('fs');
const dates = require('../core/dates');

const isoDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const isMonth = (s) => /^\d{4}-\d{2}$/.test(String(s || ''));
const today = dates.today;

function createApp({ dataDir, version = '0.0.0' }) {
  const dirs = { dataDir, backupDir: path.join(dataDir, 'backups'), logDir: path.join(dataDir, 'logs') };
  const dbFile = path.join(dataDir, 'data', 'bt-pos.db');
  // A restore scheduled before the last shutdown is applied now, before the database is opened.
  const restored = dataio.applyPending(dataDir, dbFile, dirs.backupDir, (m) => { try { fs.mkdirSync(dirs.logDir, { recursive: true }); fs.appendFileSync(path.join(dirs.logDir, 'restore.log'), `[${new Date().toISOString()}] ${m}\n`); } catch (_) { /* ignore */ } });
  const db = openDatabase(dbFile);
  const migration = migrate(db, migrations, { backupDir: dirs.backupDir });
  settings.seedSettings(db);
  const sessions = new authLib.Sessions(db);
  const passwordOk = (c, pw) => authLib.verifyPassword(String(pw ?? ''), db.get('SELECT password_hash FROM users WHERE id = ?', c.user.id).password_hash);
  const SECRET_KEYS = ['sheets_url', 'sheets_token', 'backup_copy_dir'];
  const logoOk = (uri) => {
    const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(uri || '')); if (!m) throw bad('Choose a PNG or JPG picture.');
    const buf = Buffer.from(m[2], 'base64'); if (buf.length > 1000000) throw bad('The picture is too big. Use one under 1 MB.');
    const png = buf.slice(0, 4).toString('hex') === '89504e47', jpg = buf.slice(0, 3).toString('hex') === 'ffd8ff'; if ((m[1] === 'png' && !png) || (m[1] === 'jpeg' && !jpg)) throw bad('This file is not a real picture.'); return uri;
  };

  const businessInfo = () => {
    const s = settings.getAll(db);
    return { name: s.business_name, tagline: s.business_tagline, address: s.business_address, phone: s.business_phone };
  };

  const H = {
    // ---------- public ----------
    'auth.status': { auth: false, fn: () => ({ needsSetup: authLib.needsSetup(db), business: businessInfo(), version }) },
    'auth.setup': { auth: false, fn: (_c, p) => {
      authLib.setupAdmin(db, p);
      return sessions.login(p.username, p.password);
    } },
    'auth.login': { auth: false, fn: (_c, p) => sessions.login(p?.username, p?.password) },

    // ---------- any signed-in user ----------
    'auth.logout': { fn: (c) => { sessions.logout(c.token); return true; } },
    'auth.me': { fn: (c) => c.user },
    'auth.changePassword': { fn: (c, p) => { authLib.changeOwnPassword(db, c.user, p?.currentPassword, p?.newPassword); return true; } },
    'settings.get': { fn: (c) => { const all = settings.getAll(db); all.has_logo = all.business_logo ? '1' : '0'; delete all.business_logo;
      if (!authLib.can(c.user.permissions, 'settings.manage')) for (const k of SECRET_KEYS) delete all[k]; return all; } },
    'settings.logo': { fn: () => ({ logo: settings.get(db, 'business_logo', '') || null }) },
    'settings.setLogo': { perm: 'settings.manage', fn: (c, p) => { const uri = logoOk(p?.dataUri); db.run(`INSERT INTO settings(key,value) VALUES ('business_logo', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, uri); audit(db, c.user, 'settings.logo_changed', 'settings', null); return true; } },
    'settings.clearLogo': { perm: 'settings.manage', fn: (c) => { db.run(`DELETE FROM settings WHERE key = 'business_logo'`); audit(db, c.user, 'settings.logo_removed', 'settings', null); return true; } },
    'system.health': { fn: () => ({ ...system.health(db, { ...dirs, version }), backupCopyError: settings.get(db, 'backup_copy_error', '') || null, sheets: sync.status(db), restoredOnStart: restored.applied }) },

    // ---------- permissioned ----------
    'settings.update': { perm: 'settings.manage', fn: (c, p) => {
      const changed = settings.update(db, p);
      audit(db, c.user, 'settings.updated', 'settings', null, Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, SECRET_KEYS.includes(k) ? '(changed)' : v])));
      const all = settings.getAll(db); delete all.business_logo; return all;
    } },
    'users.list': { perm: 'users.manage', fn: () => ({ users: authLib.listUsers(db), permissionGroups: PERMISSIONS,
      roles: db.all('SELECT name, label FROM roles ORDER BY name') }) },
    'users.create': { perm: 'users.manage', fn: (c, p) => ({ id: authLib.createUser(db, c.user, p) }) },
    'users.update': { perm: 'users.manage', fn: (c, p) => { authLib.updateUser(db, sessions, c.user, Number(p?.id), p); return true; } },
    'users.resetPassword': { perm: 'users.manage', fn: (c, p) => { authLib.resetPassword(db, sessions, c.user, Number(p?.id), p?.newPassword); return true; } },
    'audit.list': { perm: 'audit.view', fn: (_c, p) => listAudit(db, p || {}) },
    'backup.list': { perm: 'backup.manage', fn: () => ({ backups: backup.listBackups(dirs.backupDir), backupDir: dirs.backupDir }) },
    'backup.create': { perm: 'backup.manage', fn: (c) => {
      const b = backup.createManualBackup(db, dirs.backupDir); const copy = backup.copyOut(b.file, settings.get(db, 'backup_copy_dir', ''));
      db.run(`INSERT INTO settings(key,value) VALUES ('backup_copy_error', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, copy.ok ? '' : copy.error);
      audit(db, c.user, 'backup.manual', 'database', null, { file: path.basename(b.file), size: b.size, copied: !copy.skipped && copy.ok });
      return { ...b, copy };
    } },
    'backup.restore': { perm: 'backup.manage', fn: (c, p) => {
      if (!passwordOk(c, p?.password)) throw bad('Your password is not correct.', { password: true });
      let file = p?.file; if (p?.name) { const hit = backup.listBackups(dirs.backupDir).find((b) => b.name === p.name); if (!hit) throw bad('That backup was not found.'); file = hit.file; }
      if (!file) throw bad('Choose a backup to restore.'); return dataio.restoreFile(db, dirs, c.user, String(file)); } },
    'data.exportJson': { perm: 'backup.manage', fn: (c) => { audit(db, c.user, 'data.exported', 'database', null); const text = dataio.exportJson(db, { appVersion: version });
      return { filename: `bt-pos-data-${dates.today()}.json`, mime: 'application/json', base64: Buffer.from(text, 'utf8').toString('base64') }; } },
    'data.importJson': { perm: 'backup.manage', fn: (c, p) => {
      if (!passwordOk(c, p?.password)) throw bad('Your password is not correct.', { password: true });
      const text = typeof p?.text === 'string' ? p.text : (p?.file ? fs.readFileSync(String(p.file), 'utf8') : ''); if (!text) throw bad('Choose a file to import.'); return dataio.importJson(db, dirs, c.user, text); } },
    'backup.autoNow': { perm: 'backup.manage', fn: () => autobackup.tick(db, dirs.backupDir, Date.now() + 1e12) },
    'roles.list': { perm: 'users.manage', fn: () => ({ roles: db.all('SELECT name, label, permissions, is_system FROM roles ORDER BY name').map((r) => ({ name: r.name, label: r.label, permissions: JSON.parse(r.permissions), isSystem: !!r.is_system })), permissionGroups: PERMISSIONS }) },
    'roles.update': { perm: 'users.manage', fn: (c, p) => {
      const role = db.get('SELECT * FROM roles WHERE name = ?', String(p?.name)); if (!role) throw bad('Role not found.'); if (role.name === 'admin') throw bad('The administrator role always has every permission and cannot be changed.');
      const all = Object.values(PERMISSIONS).flatMap((g) => Object.keys(g)); const perms = [...new Set(Array.isArray(p?.permissions) ? p.permissions.map(String) : [])]; const unknown = perms.filter((x) => !all.includes(x)); if (unknown.length) throw bad(`Unknown permission: ${unknown[0]}`);
      db.tx(() => { db.run('UPDATE roles SET permissions = ? WHERE name = ?', JSON.stringify(perms), role.name); audit(db, c.user, 'role.updated', 'role', role.name, { permissions: perms.length }); }); return { name: role.name, permissions: perms }; } },
    'sync.status': { perm: 'settings.manage', fn: () => sync.status(db) },
    'sync.test': { perm: 'settings.manage', fn: async () => sync.test(db) },
    'sync.now': { perm: 'settings.manage', fn: async () => sync.flush(db, { force: true }) },
    'sync.sendAll': { perm: 'settings.manage', fn: async (c) => { const n = sync.queueAll(db); audit(db, c.user, 'sync.send_all', 'sheets', null, { queued: n }); const r = await sync.flush(db, { force: true }); return { queued: n, ...r }; } },
    'sync.script': { perm: 'settings.manage', fn: () => ({ script: sheetsScript.script(settings.get(db, 'sheets_token', '')) }) },
    'system.integrityCheck': { perm: 'backup.manage', fn: (c) => system.integrityCheck(db, c.user) },

    'products.list': { perm: 'products.view', fn: (c, p) => ({
      products: products.listProducts(db, p, authLib.can(c.user.permissions, 'products.view_cost')),
      canSeeCost: authLib.can(c.user.permissions, 'products.view_cost'), lookups: products.lookups(db) }) },
    'products.get': { perm: 'products.view', fn: (c, p) => products.getProduct(db, Number(p?.id), authLib.can(c.user.permissions, 'products.view_cost')) },
    'products.create': { perm: 'products.manage', fn: (c, p) => products.createProduct(db, c.user, p) },
    'products.update': { perm: 'products.manage', fn: (c, p) => { products.updateProduct(db, c.user, Number(p?.id), p); return true; } },
    'products.setActive': { perm: 'products.manage', fn: (c, p) => { products.setActive(db, c.user, Number(p?.id), !!p?.active); return true; } },
    'products.adjust': { perm: 'inventory.adjust', fn: (c, p) => products.adjustStock(db, c.user, { ...p, productId: Number(p?.productId) }) },

    // ---------- customers and suppliers ----------
    'customers.list': { perm: 'customers.view', fn: (_c, p) => ({ customers: parties.list(db, 'customer', p), walkIn: parties.walkIn(db) }) },
    'customers.search': { perm: 'customers.view', fn: (_c, p) => ({ customers: parties.search(db, 'customer', p?.q), walkIn: parties.walkIn(db) }) },
    'customers.get': { perm: 'customers.view', fn: (_c, p) => parties.get(db, 'customer', Number(p?.id)) },
    'customers.create': { perm: 'customers.create', fn: (c, p) => parties.create(db, c.user, 'customer', p) },
    'customers.update': { perm: 'customers.manage', fn: (c, p) => { parties.update(db, c.user, 'customer', Number(p?.id), p); return true; } },
    'customers.setActive': { perm: 'customers.manage', fn: (c, p) => { parties.setActive(db, c.user, 'customer', Number(p?.id), !!p?.active); return true; } },
    'customers.ledger': { perm: 'customers.view', fn: (_c, p) => ({ ledger: parties.ledger(db, 'customer', Number(p?.id), p), vouchers: parties.vouchers(db, 'customer', Number(p?.id)), party: parties.get(db, 'customer', Number(p?.id)) }) },
    'customers.receivePayment': { perm: 'customers.payments', fn: (c, p) => parties.recordPayment(db, c.user, 'customer', Number(p?.id), p) },
    'customers.adjust': { perm: 'customers.manage', fn: (c, p) => parties.adjust(db, c.user, 'customer', Number(p?.id), p) },
    'returnables.list': { perm: 'customers.returnables', fn: (_c, p) => returnables.list(db, p || {}) },
    'returnables.record': { perm: 'customers.returnables', fn: (c, p) => returnables.record(db, c.user, p || {}) },
    'suppliers.list': { perm: 'suppliers.manage', fn: (_c, p) => ({ suppliers: parties.list(db, 'supplier', p) }) },
    'suppliers.get': { perm: 'suppliers.manage', fn: (_c, p) => parties.get(db, 'supplier', Number(p?.id)) },
    'suppliers.create': { perm: 'suppliers.manage', fn: (c, p) => parties.create(db, c.user, 'supplier', p) },
    'suppliers.update': { perm: 'suppliers.manage', fn: (c, p) => { parties.update(db, c.user, 'supplier', Number(p?.id), p); return true; } },
    'suppliers.setActive': { perm: 'suppliers.manage', fn: (c, p) => { parties.setActive(db, c.user, 'supplier', Number(p?.id), !!p?.active); return true; } },
    'suppliers.ledger': { perm: 'suppliers.manage', fn: (_c, p) => ({ ledger: parties.ledger(db, 'supplier', Number(p?.id), p), vouchers: parties.vouchers(db, 'supplier', Number(p?.id)), party: parties.get(db, 'supplier', Number(p?.id)) }) },
    'suppliers.pay': { perm: 'suppliers.payments', fn: (c, p) => parties.recordPayment(db, c.user, 'supplier', Number(p?.id), p) },
    'suppliers.adjust': { perm: 'suppliers.payments', fn: (c, p) => parties.adjust(db, c.user, 'supplier', Number(p?.id), p) },
    'vouchers.cancel': { perm: 'customers.manage', fn: (c, p) => parties.cancelVoucher(db, c.user, Number(p?.id), p?.reason) },

    // ---------- purchases ----------
    'purchases.create': { perm: 'suppliers.manage', fn: (c, p) => purchases.create(db, c.user, p, 'purchase') },
    'purchases.return': { perm: 'suppliers.manage', fn: (c, p) => purchases.create(db, c.user, p, 'return') },
    'purchases.get': { perm: 'suppliers.manage', fn: (_c, p) => purchases.get(db, Number(p?.id)) },
    'purchases.list': { perm: 'suppliers.manage', fn: (_c, p) => purchases.list(db, p) },
    'purchases.cancel': { perm: 'suppliers.manage', fn: (c, p) => purchases.cancel(db, c.user, Number(p?.id), p?.reason) },

    // ---------- expenses ----------
    'expenses.list': { perm: 'expenses.manage', fn: (_c, p) => ({ ...expenses.list(db, p), categories: expenses.categories(db, { includeInactive: true }) }) },
    'expenses.create': { perm: 'expenses.manage', fn: (c, p) => expenses.create(db, c.user, p) },
    'expenses.cancel': { perm: 'expenses.manage', fn: (c, p) => expenses.cancel(db, c.user, Number(p?.id), p?.reason) },
    'expenses.addCategory': { perm: 'expenses.manage', fn: (c, p) => expenses.addCategory(db, c.user, p?.name) },
    'expenses.setCategoryActive': { perm: 'expenses.manage', fn: (c, p) => { expenses.setCategoryActive(db, c.user, Number(p?.id), !!p?.active); return true; } },

    // ---------- bank and cash ----------
    'bank.accounts': { perm: 'bank.manage', fn: () => ({ accounts: treasury.listAccounts(db), transactions: treasury.listTx(db, { limit: 100 }) }) },
    'bank.accountChoices': { fn: () => ({ banks: treasury.listAccounts(db).filter((a) => !a.isCash && !a.isUnassigned && a.isActive).map((a) => ({ id: a.id, name: a.name, isDefault: !!a.isDefault })) }) },
    'bank.create': { perm: 'bank.manage', fn: (c, p) => treasury.createBank(db, c.user, p) },
    'bank.setActive': { perm: 'bank.manage', fn: (c, p) => { treasury.setBankActive(db, c.user, Number(p?.id), !!p?.active); return true; } },
    'bank.setDefault': { perm: 'bank.manage', fn: (c, p) => { settings.update(db, {}); db.run(`INSERT INTO settings(key,value) VALUES ('default_bank_account_id', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, String(Number(p?.id))); audit(db, c.user, 'bank.default_set', 'bank_account', p?.id); return true; } },
    'bank.transaction': { perm: 'bank.manage', fn: (c, p) => treasury.moneyTx(db, c.user, p) },
    'bank.cancelTransaction': { perm: 'bank.manage', fn: (c, p) => treasury.cancelMoney(db, c.user, Number(p?.id), p?.reason) },
    'bank.statement': { perm: 'bank.manage', fn: (_c, p) => treasury.statement(db, p?.account === 'cash' ? 'cash' : Number(p?.account), p) },

    // ---------- vouchers ----------
    'vouchers.register': { perm: 'vouchers.manage', fn: (_c, p) => vouchers.register(db, p) },
    'vouchers.detail': { perm: 'vouchers.manage', fn: (_c, p) => vouchers.detail(db, p?.family, Number(p?.id)) },
    'vouchers.accounts': { perm: 'vouchers.manage', fn: () => ({ accounts: vouchers.chooseAccounts(db) }) },
    'vouchers.create': { perm: 'vouchers.manage', fn: (c, p) => vouchers.create(db, c.user, p) },
    'vouchers.cancelGeneral': { perm: 'vouchers.manage', fn: (c, p) => vouchers.cancel(db, c.user, Number(p?.id), p?.reason) },

    'reports.list': { perm: 'reports.view', fn: () => ({ reports: reports.REPORT_LIST }) },
    'reports.run': { perm: 'reports.view', fn: (c, p) => { if (!reports.REPORT_LIST.some((r) => r.id === p?.id)) throw bad('Unknown report.'); for (const k of ['from', 'to']) if (p?.[k] && !isoDate(p[k])) throw bad('Pick a valid date range.');
      return reports.run(db, p.id, p, { canCost: authLib.can(c.user.permissions, 'products.view_cost') }); } },
    'reports.export': { perm: 'reports.export', fn: (c, p) => { if (!reports.REPORT_LIST.some((r) => r.id === p?.id)) throw bad('Unknown report.');
      const t = reports.run(db, p.id, p, { canCost: authLib.can(c.user.permissions, 'products.view_cost') });
      audit(db, c.user, 'report.exported', 'report', p.id, { from: p.from, to: p.to }); const buf = require('../core/xlsx').buildXlsx(t, t.title);
      return { filename: `${t.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${dates.today()}.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: buf.toString('base64') }; } },
    'reports.profitLoss': { perm: 'reports.view', fn: (_c, p) => { if (!isoDate(p?.from) || !isoDate(p?.to)) throw bad('Pick a valid date range.'); return reports.profitLoss(db, { from: p.from, to: p.to }); } },
    'reports.balances': { perm: 'reports.view', fn: (_c, p) => { if (!isoDate(p?.asOf)) throw bad('Pick a valid date.'); return reports.balances(db, p.asOf); } },

    // ---------- daily sheet, closing ----------
    'dailysheet.get': { perm: 'daily_sheet.view', fn: (c, p) => { const d = p?.date || today(); if (!isoDate(d)) throw bad('Pick a valid date.'); const sh = reports.dailySheet(db, d);
      if (!authLib.can(c.user.permissions, 'products.view_cost')) { delete sh.pl; sh.grossProfit = null; sh.netOperatingProfit = null; } return sh; } },
    'closing.list': { perm: 'month.close', fn: () => ({ closings: closing.list(db) }) },
    'closing.preview': { perm: 'month.close', fn: (_c, p) => closing.snapshot(db, String(p?.month)) },
    'closing.close': { perm: 'month.close', fn: (c, p) => closing.close(db, c.user, String(p?.month)) },
    'closing.reopen': { perm: 'month.reopen', fn: (c, p) => { const u = db.get('SELECT password_hash FROM users WHERE id = ?', c.user.id);
      return closing.reopen(db, c.user, String(p?.month), p?.reason, authLib.verifyPassword(String(p?.password ?? ''), u.password_hash)); } },

    // ---------- billing ----------
    'sales.create': { perm: 'billing.create', fn: (c, p) => sales.createSale(db, c.user, p) },
    'sales.get': { perm: 'billing.reprint', fn: (c, p) => sales.getSale(db, Number(p?.id), { canCost: authLib.can(c.user.permissions, 'products.view_cost') }) },
    'sales.list': { perm: 'billing.reprint', fn: (_c, p) => sales.listSales(db, p) },
    'sales.cancel': { perm: 'billing.cancel', fn: (c, p) => sales.cancelSale(db, c.user, Number(p?.id), p?.reason) },
    'sales.return': { perm: 'billing.cancel', fn: (c, p) => saleReturns.createReturn(db, c.user, p) },

    'dashboard.summary': { perm: 'dashboard.view', fn: (c, p) => {
      const mode = p?.mode === 'month' ? 'month' : 'day';
      const value = p?.value || (mode === 'month' ? today().slice(0, 7) : today());
      if (mode === 'day' && !isoDate(value)) throw bad('Pick a valid date.');
      if (mode === 'month' && !isMonth(value)) throw bad('Pick a valid month.');
      // A figure is a real number only when the module that feeds it exists; otherwise null (shown as a dash).
      return { period: { mode, value }, live: false, ...metrics.dashboard(db, mode, value, { canCost: authLib.can(c.user.permissions, 'products.view_cost') }) };
    } },
  };

  /** Single entry point. Returns { ok, data } or { ok:false, error }. Never throws. */
  async function invoke(channel, payload, token) {
    const h = typeof channel === 'string' && Object.hasOwn(H, channel) ? H[channel] : null;
    if (!h) return { ok: false, error: { code: 'NO_SUCH_CHANNEL', message: 'Unknown request.' } };
    try {
      const ctx = { token, user: null };
      if (h.auth !== false) {
        ctx.user = sessions.resolve(token);
        // While a temporary password is pending, only these (own-account + read-only) calls work.
        const ownPw = ['auth.me', 'auth.changePassword', 'auth.logout', 'settings.get', 'system.health'];
        if (ctx.user.mustChangePassword && !ownPw.includes(channel)) {
          throw new AppError('MUST_CHANGE_PASSWORD', 'Please set a new password before continuing.');
        }
        if (h.perm && !authLib.can(ctx.user.permissions, h.perm)) throw denied();
      }
      if (payload != null && typeof payload !== 'object') throw bad('Invalid request.');
      return { ok: true, data: await h.fn(ctx, payload || {}) };
    } catch (err) {
      if (err instanceof AppError) return { ok: false, error: { code: err.code, message: err.message, fields: err.fields } };
      const text = String(err?.message || err);
      // SQLite constraint failures from our own triggers are meaningful to show
      if (/immutable|append-only/.test(text)) return { ok: false, error: { code: 'IMMUTABLE', message: text } };
      logError(db, 'ipc:' + channel, err, { channel });
      return { ok: false, error: { code: 'INTERNAL', message: 'Something went wrong. The problem was recorded in the error log; your data was not changed.' } };
    }
  }

  /** Background jobs: scheduled backup and Google Sheets sync. Called at start and every few minutes by the Windows app. */
  async function tick(opts = {}) {
    const out = {};
    try { out.backup = autobackup.tick(db, dirs.backupDir, opts.now); } catch (e) { logError(db, 'tick:backup', e); out.backup = { error: String(e.message || e) }; }
    try { out.sync = await sync.flush(db, { fetchImpl: opts.fetchImpl || fetch, now: opts.now }); } catch (e) { logError(db, 'tick:sync', e); out.sync = { error: String(e.message || e) }; }
    return out;
  }
  return { invoke, db, sessions, dirs, migration, tick, restored, close: () => db.close(), channels: Object.keys(H) };
}

module.exports = { createApp };
