'use strict';
/** The small Google Apps Script the owner pastes into their Google Sheet (Extensions > Apps Script). */
const TEMPLATE = `// Bismillah Traders POS - receives data from the program and keeps it in this Google Sheet.
// 1) Paste this whole file into Extensions > Apps Script.  2) Deploy > New deployment > Web app:
//    Execute as: Me, Who has access: Anyone.  3) Copy the Web app URL into the program (Settings > Google Sheets).
var TOKEN = '__TOKEN__';   // must match the secret code shown in the program

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var body = JSON.parse(e.postData.contents);
    if (!body || body.token !== TOKEN) return reply({ ok: false, error: 'Wrong secret code' });
    if (body.action === 'ping') return reply({ ok: true, app: 'bt-pos-sheets', version: 1 });
    if (body.action !== 'upsert') return reply({ ok: false, error: 'Unknown request' });
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var counts = {};
    Object.keys(body.sheets || {}).forEach(function (name) { counts[name] = upsert(ss, name, body.sheets[name]); });
    return reply({ ok: true, counts: counts });
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doGet() { return reply({ ok: true, app: 'bt-pos-sheets', hint: 'The program sends data here. Nothing to see.' }); }

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// One tab per kind of record. The first column is "id": a record is updated in place if its id is already there.
function upsert(ss, name, t) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  var cols = t.columns, width = cols.length;
  if (sh.getLastRow() === 0) { sh.getRange(1, 1, 1, width).setValues([cols]); }
  var last = sh.getLastRow();
  var ids = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues() : [];
  var rowOf = {};
  ids.forEach(function (r, i) { rowOf[String(r[0])] = i + 2; });
  var append = [];
  t.rows.forEach(function (row) {
    var values = cols.map(function (c) { var v = row[c]; return v === null || v === undefined ? '' : v; });
    var at = rowOf[String(row[cols[0]])];
    if (at) { sh.getRange(at, 1, 1, width).setValues([values]); } else { append.push(values); }
  });
  if (append.length) { sh.getRange(sh.getLastRow() + 1, 1, append.length, width).setValues(append); }
  return t.rows.length;
}
`;
module.exports = { script: (token) => TEMPLATE.replace('__TOKEN__', String(token || 'PASTE-YOUR-SECRET-CODE')), TEMPLATE };
