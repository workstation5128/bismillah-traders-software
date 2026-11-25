'use strict';
/** Scheduled backups: keep the newest N, optionally copy each one to an extra folder. Safe to call as often as you like. */
const fs = require('fs');
const backup = require('./backup');
const settings = require('./settings');

function tick(db, backupDir, nowMs = Date.now()) {
  if (settings.get(db, 'auto_backup_enabled', '1') !== '1') return { created: false, reason: 'off' };
  const hours = Number(settings.get(db, 'auto_backup_hours', '24')) || 24; const keep = Number(settings.get(db, 'auto_backup_keep', '14')) || 14;
  const last = settings.get(db, 'last_auto_backup_at', '');
  if (last && nowMs - new Date(last).getTime() < hours * 3600000) return { created: false, reason: 'not due' };
  const b = backup.createBackup(db, backupDir, 'auto', 'auto');
  db.run(`INSERT INTO settings(key,value) VALUES ('last_auto_backup_at', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, new Date(nowMs).toISOString());
  const autos = backup.listBackups(backupDir).filter((x) => x.kind === 'auto'); const removed = [];
  for (const old of autos.slice(keep)) { try { fs.unlinkSync(old.file); removed.push(old.name); } catch (_) { /* in use: leave it */ } }
  const copy = backup.copyOut(b.file, settings.get(db, 'backup_copy_dir', ''));
  db.run(`INSERT INTO settings(key,value) VALUES ('backup_copy_error', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, copy.ok ? '' : copy.error);
  return { created: true, file: b.file, removed, copyError: copy.ok ? null : copy.error };
}
module.exports = { tick };
