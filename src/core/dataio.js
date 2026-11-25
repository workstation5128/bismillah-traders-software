'use strict';
/**
 * Moving data in and out:
 *  - exportJson: everything in the database as one readable JSON file
 *  - importJson / restoreFile: never touch the live database. They build a checked candidate, take a safety backup,
 *    and schedule a swap that happens at the next start (the program restarts itself).
 */
const fs = require('fs');
const path = require('path');
const { openDatabase } = require('./db');
const { migrate } = require('./migrate');
const migrations = require('./migrations');
const backup = require('./backup');
const settings = require('./settings');
const { bad } = require('./errors');
const { audit } = require('./audit');
const products = require('./products');

const LATEST = Math.max(...migrations.map((m) => m.version));
const tableNames = (db) => db.all(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).map((r) => r.name);

function exportJson(db, { appVersion }) {
  const tables = {}; for (const t of tableNames(db)) tables[t] = db.all(`SELECT * FROM "${t}"`);
  const schema = db.get('SELECT MAX(version) v FROM schema_migrations').v;
  return JSON.stringify({ format: 'bt-pos-backup', formatVersion: 1, appVersion, schemaVersion: schema, exportedAt: new Date().toISOString(), databaseId: settings.get(db, 'database_id', ''), tables });
}

/** Open a candidate database file read-only-ish (a copy) and decide whether it is safe to restore. */
function inspectDb(file, workDir) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw bad('That file was not found.');
  const head = Buffer.alloc(16); const fd = fs.openSync(file, 'r'); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
  if (head.toString('latin1', 0, 15) !== 'SQLite format 3') throw bad('This is not a Bismillah Traders POS backup file.');
  fs.mkdirSync(workDir, { recursive: true }); const copy = path.join(workDir, `candidate-${Date.now()}.db`); fs.copyFileSync(file, copy);
  let c; try { c = openDatabase(copy); } catch { fs.rmSync(copy, { force: true }); throw bad('This backup file is damaged and cannot be opened.'); }
  try {
    const have = new Set(tableNames(c)); for (const t of ['schema_migrations', 'users', 'settings', 'journal_entries']) if (!have.has(t)) throw bad('This is not a Bismillah Traders POS backup file.');
    const v = c.get('SELECT MAX(version) v FROM schema_migrations').v || 0;
    if (v > LATEST) throw bad(`This backup was made by a newer version of the program (schema ${v}). Install the newest version first.`);
    const ok = c.pragma('integrity_check').map((r) => Object.values(r)[0]); if (ok.length !== 1 || ok[0] !== 'ok') throw bad('This backup file is damaged (integrity check failed).');
    if (c.pragma('foreign_key_check').length) throw bad('This backup file has broken links between records and was refused.');
    const t = c.get('SELECT COALESCE(SUM(debit),0) d, COALESCE(SUM(credit),0) cr FROM journal_lines'); if (t.d !== t.cr) throw bad('The accounts in this backup do not balance, so it was refused.');
    if (!c.get(`SELECT 1 x FROM users WHERE role = 'admin' AND is_active = 1`)) throw bad('This backup has no active administrator, so nobody could sign in. It was refused.');
    return { candidate: copy, schemaVersion: v, users: c.get('SELECT COUNT(*) n FROM users').n, bills: have.has('sales') ? c.get('SELECT COUNT(*) n FROM sales').n : 0, businessName: settings.get(c, 'business_name', ''), exportedAt: null };
  } catch (e) { try { c.close(); } catch (_) { /* ignore */ } fs.rmSync(copy, { force: true }); throw e; }
  finally { try { c.close(); } catch (_) { /* already closed */ } }
}

/** Queue a candidate file to replace the live database at next start. */
function schedule(db, dirs, user, candidatePath, source) {
  const pendingDir = path.join(dirs.dataDir, 'restore'); fs.mkdirSync(pendingDir, { recursive: true });
  const safety = backup.createSafetyBackup(db, dirs.backupDir, 'before-restore');
  fs.copyFileSync(candidatePath, path.join(pendingDir, 'pending.db')); fs.writeFileSync(path.join(pendingDir, 'pending.json'), JSON.stringify({ source, user: user?.username, at: new Date().toISOString() }));
  fs.rmSync(candidatePath, { force: true }); audit(db, user, 'backup.restore_scheduled', 'database', null, { source, safety: path.basename(safety.file) });
  return { scheduled: true, safetyBackup: safety.file, needsRestart: true };
}

function restoreFile(db, dirs, user, file) {
  const info = inspectDb(file, path.join(dirs.dataDir, 'restore')); return { ...schedule(db, dirs, user, info.candidate, path.basename(file)), info: { schemaVersion: info.schemaVersion, users: info.users, bills: info.bills, businessName: info.businessName } };
}

/** JSON import: only for data written by the same schema version. Builds a fresh database from it and checks it like any restore. */
function importJson(db, dirs, user, text) {
  let j; try { j = JSON.parse(text); } catch { throw bad('This file is not a valid backup (it could not be read).'); }
  if (!j || j.format !== 'bt-pos-backup' || typeof j.tables !== 'object') throw bad('This is not a Bismillah Traders POS JSON backup.');
  if (j.schemaVersion !== LATEST) throw bad(`This JSON backup is from database version ${j.schemaVersion}, but this program uses version ${LATEST}. Restore the .db backup instead (it upgrades itself), or use the same program version.`);
  const work = path.join(dirs.dataDir, 'restore'); fs.mkdirSync(work, { recursive: true }); const tmp = path.join(work, `import-${Date.now()}.db`);
  const c = openDatabase(tmp);
  try {
    migrate(c, migrations, { backupDir: dirs.backupDir });
    c.exec('PRAGMA foreign_keys = OFF');
    c.tx(() => {
      for (const [t, rows] of Object.entries(j.tables)) {
        if (!/^[a-z_]+$/.test(t) || !tableNames(c).includes(t) || !Array.isArray(rows)) continue;
        const cols = c.all(`PRAGMA table_info("${t}")`).map((x) => x.name);
        for (const r of rows) { const use = Object.keys(r).filter((k) => cols.includes(k)); if (!use.length) continue;
          c.run(`INSERT OR REPLACE INTO "${t}" (${use.map((k) => `"${k}"`).join(',')}) VALUES (${use.map(() => '?').join(',')})`, ...use.map((k) => r[k])); }
      }
    });
    c.exec('PRAGMA foreign_keys = ON'); const missing = products.stockMismatches(c).length; if (missing) throw bad('The stock figures in this file do not match its stock movements, so it was refused.');
  } catch (e) { try { c.close(); } catch (_) { /* ignore */ } fs.rmSync(tmp, { force: true }); throw e; }
  c.close();
  try { const info = inspectDb(tmp, work); fs.rmSync(tmp, { force: true }); return { ...schedule(db, dirs, user, info.candidate, 'JSON import'), info: { schemaVersion: info.schemaVersion, users: info.users, bills: info.bills, businessName: info.businessName } }; }
  catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

/** Called before the database is opened. Swaps in a scheduled restore, keeping a safety copy of what it replaces. */
function applyPending(dataDir, dbFile, backupDir, log = () => {}) {
  const pending = path.join(dataDir, 'restore', 'pending.db'); if (!fs.existsSync(pending)) return { applied: false };
  try {
    if (fs.existsSync(dbFile)) { const cur = openDatabase(dbFile); try { backup.createSafetyBackup(cur, backupDir, 'replaced-by-restore'); } finally { cur.close(); } }
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(dbFile + ext, { force: true });
    fs.copyFileSync(pending, dbFile); fs.rmSync(pending, { force: true }); fs.rmSync(path.join(dataDir, 'restore', 'pending.json'), { force: true });
    log('restore applied'); return { applied: true };
  } catch (e) { log('restore FAILED: ' + (e.stack || e)); fs.rmSync(pending, { force: true }); return { applied: false, error: String(e.message || e) }; }
}
module.exports = { exportJson, inspectDb, restoreFile, importJson, applyPending, LATEST };
