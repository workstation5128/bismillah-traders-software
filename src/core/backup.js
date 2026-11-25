'use strict';
const fs = require('fs');
const path = require('path');

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 23);   // includes milliseconds: a rotated-out name is never reused

/** Full database snapshot into <backupDir>/<kind>/. Never overwrites: two backups in one second get -2, -3 ... */
function createBackup(db, backupDir, kind, label) {
  const dir = path.join(backupDir, kind);
  fs.mkdirSync(dir, { recursive: true });
  const safe = String(label || kind).replace(/[^a-z0-9_.-]+/gi, '-').slice(0, 60);
  const base = `bt-pos_${stamp()}_${safe}`; let file = path.join(dir, `${base}.db`); let n = 1;
  while (fs.existsSync(file)) file = path.join(dir, `${base}-${++n}.db`);
  db.backupTo(file);
  return { file, size: fs.statSync(file).size, kind };
}
const createSafetyBackup = (db, backupDir, label) => createBackup(db, backupDir, 'safety', label);
const createManualBackup = (db, backupDir) => createBackup(db, backupDir, 'manual', 'manual');

function listBackups(backupDir) {
  const out = [];
  for (const kind of ['manual', 'auto', 'safety']) {
    const dir = path.join(backupDir, kind);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.db')) continue;
      const st = fs.statSync(path.join(dir, f));
      out.push({ kind, name: f, file: path.join(dir, f), size: st.size, modified: st.mtime.toISOString() });
    }
  }
  return out.sort((a, b) => b.modified.localeCompare(a.modified) || b.name.localeCompare(a.name));
}

/** Copy a backup to the owner's extra folder (a USB drive, or the Google Drive for desktop folder). Never throws. */
function copyOut(file, copyDir) {
  if (!copyDir) return { ok: true, skipped: true };
  try { fs.mkdirSync(copyDir, { recursive: true }); fs.copyFileSync(file, path.join(copyDir, path.basename(file))); return { ok: true }; }
  catch (e) { return { ok: false, error: String(e.message || e) }; }
}

module.exports = { createBackup, createSafetyBackup, createManualBackup, listBackups, copyOut };
