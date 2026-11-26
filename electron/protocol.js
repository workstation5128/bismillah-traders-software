'use strict';
// Maps app://bt/<path> to a file inside src/renderer. Reads the file ourselves (works inside app.asar) and sets the
// MIME type explicitly, so ES modules and dynamic import() always load.
const path = require('path');
const fs = require('fs');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8' };

function resolveRendererFile(root, urlString) {
  let rel;
  try { rel = decodeURIComponent(new URL(urlString).pathname); } catch { return null; }
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(root, rel));
  if (file !== root && !file.startsWith(root + path.sep)) return null;      // never outside the renderer folder
  return file;
}
function serve(root, urlString) {
  const file = resolveRendererFile(root, urlString);
  if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return { status: 404, mime: 'text/plain; charset=utf-8', body: Buffer.from('Not found') };
  return { status: 200, mime: MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', body: fs.readFileSync(file) };
}
module.exports = { resolveRendererFile, serve, MIME };
