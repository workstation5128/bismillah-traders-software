'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const { serve, resolveRendererFile } = require('../electron/protocol');
const ROOT = path.join(__dirname, '..', 'src', 'renderer');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test('app:// URLs map to real files with the right MIME type', () => {
  const js = serve(ROOT, 'app://bt/js/views/billing.js'); assert.equal(js.status, 200); assert.equal(js.mime, 'text/javascript; charset=utf-8'); assert.ok(js.body.length > 1000);
  const home = serve(ROOT, 'app://bt/'); assert.equal(home.status, 200); assert.match(home.mime, /^text\/html/);
  assert.equal(serve(ROOT, 'app://bt/assets/logo-emblem.png').mime, 'image/png');
});
test('paths outside the renderer folder are refused', () => {
  assert.equal(serve(ROOT, 'app://bt/../../package.json').status, 404);
  assert.equal(serve(ROOT, 'app://bt/%2e%2e/%2e%2e/package.json').status, 404);
  assert.equal(resolveRendererFile(ROOT, 'app://bt/..%2f..%2fpackage.json'), null, 'encoded slashes cannot escape');
  assert.equal(serve(ROOT, 'app://bt/..%2f..%2fpackage.json').status, 404);
});
test('every screen the sidebar can open is a real file served as JavaScript', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'shell.js'), 'utf8');
  const mods = [...src.matchAll(/import\('\.\/([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(mods.length >= 15, 'screen list found: ' + mods.length);
  for (const m of mods) { const r = serve(ROOT, `app://bt/js/${m}`); assert.equal(r.status, 200, m); assert.match(r.mime, /javascript/, m); }
});
test('every relative import in the renderer points to a file that exists', () => {
  for (const f of walk(ROOT).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/from\s+'(\.[^']+)'/g)) assert.ok(fs.existsSync(path.resolve(path.dirname(f), m[1])), `${path.relative(ROOT, f)} imports missing ${m[1]}`);
  }
});
