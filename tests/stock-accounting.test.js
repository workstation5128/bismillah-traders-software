'use strict';
process.env.TZ = 'Asia/Karachi';
const test = require('node:test'); const assert = require('node:assert/strict');
const path = require('path');
const { tmp, adminApp, acct } = require('./helpers');
const { openDatabase } = require('../src/core/db');
const { migrate } = require('../src/core/migrate');
const all = require('../src/core/migrations');
const products = require('../src/core/products');

const COLA = { name: 'Cola', brand: 'Coca-Cola', category: 'Soft drinks', size: '500ml', openingPacks: 50, bottlesPerPack: 12, bottlesPerCarton: 48, bottlesPerCrate: 24, costPrice: '40', retailPrice: '45', wholesalePrice: '43', lowStockAlert: 60 };

test('opening stock, damage, found stock and counts all reach the accounts at cost', async () => {
  const { call, app } = await adminApp();
  const id = (await call('products.create', COLA)).data.id;                    // 600 x Rs.40 = Rs.24,000
  assert.equal(acct(app.db, '1200').net, 2400000); assert.equal(acct(app.db, '3000').net, -2400000);
  await call('products.adjust', { productId: id, mode: 'damage', qty: 10, unit: 'piece', note: 'Dropped crate' });          // -Rs.400
  assert.equal(acct(app.db, '1200').net, 2360000); assert.equal(acct(app.db, '5200').net, 40000);
  await call('products.adjust', { productId: id, mode: 'add', qty: 1, unit: 'pack', note: 'Found a pack' });                // +Rs.480 gain
  assert.equal(acct(app.db, '1200').net, 2408000); assert.equal(acct(app.db, '5200').net, 40000 - 48000);
  await call('products.adjust', { productId: id, mode: 'count', qty: 500, unit: 'piece', note: 'Shelf count' });            // 602 -> 500
  const stockValue = app.db.get('SELECT stock_qty * cost_price v FROM products').v;
  assert.equal(stockValue, 500 * 4000); assert.equal(acct(app.db, '1200').net, stockValue);
  assert.equal((await call('system.integrityCheck')).data.ok, true);
});

test('upgrading Stage 2 data: existing stock is posted to the accounts once, nothing else changes', async () => {
  const dir = tmp(); const backupDir = path.join(dir, 'backups'); const db = openDatabase(path.join(dir, 'x.db'));
  migrate(db, all.slice(0, 2), { backupDir });                                       // the database exactly as Stage 2 left it
  db.run(`INSERT INTO users(username,display_name,role,password_hash) VALUES ('owner','Owner','admin','x')`);
  const pid = db.run(`INSERT INTO products(name,brand,size,bottles_per_pack,cost_price,retail_price,wholesale_price,stock_qty) VALUES ('Cola','Coca-Cola','500ml',12,4000,4500,4300,590)`).lastInsertRowid;
  db.run(`INSERT INTO stock_movements(product_id,movement_type,qty_change,balance_after,unit_cost,user_id,ts) VALUES (?,?,?,?,?,1,'2026-11-10T07:00:00.000Z')`, pid, 'opening', 600, 600, 4000);
  db.run(`INSERT INTO stock_movements(product_id,movement_type,qty_change,balance_after,unit_cost,user_id,ts) VALUES (?,?,?,?,?,1,'2026-11-16T20:30:00.000Z')`, pid, 'damage', -10, 590, 4000);
  assert.equal(db.get('SELECT COUNT(*) n FROM journal_entries').n, 0, 'Stage 2 had no accounting entries for stock');

  const r = migrate(db, all, { backupDir });
  assert.deepEqual(r.applied, all.map((m) => m.version).filter((v) => v >= 3)); assert.ok(r.backup, 'safety backup taken before the upgrade');
  assert.equal(db.get('SELECT COUNT(*) n FROM journal_entries').n, 2);
  assert.equal(acct(db, '1200').net, 590 * 4000, 'inventory now equals the stock value'); assert.equal(acct(db, '3000').net, -600 * 4000); assert.equal(acct(db, '5200').net, 10 * 4000);
  const dated = db.all(`SELECT entry_date d FROM journal_entries ORDER BY id`).map((x) => x.d);
  assert.deepEqual(dated, ['2026-11-10', '2026-11-17'], 'dates are Pakistan local dates: 20:30 UTC is already the next day');
  assert.equal(db.get('SELECT stock_qty FROM products').stock_qty, 590, 'stock untouched');
  assert.equal(products.backfillStockAccounting(db), 2); assert.equal(db.get('SELECT COUNT(*) n FROM journal_entries').n, 2, 'running it again adds nothing');
  assert.equal(db.get('SELECT COUNT(*) n FROM customers WHERE is_system = 1').n, 1);
  db.close();
});
