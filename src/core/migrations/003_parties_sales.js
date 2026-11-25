'use strict';
/**
 * Migration 003 - Customers, suppliers, party vouchers (receipts / payments / adjustments), sales (bills).
 * Also links Stage 2 stock changes to the accounts (opening stock, damage, adjustments) so that
 * stock and the Inventory account always agree. Existing stock movements are back-filled safely.
 */
const SQL = `
CREATE TABLE customers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  phone      TEXT NOT NULL DEFAULT '',
  address    TEXT NOT NULL DEFAULT '',
  notes      TEXT NOT NULL DEFAULT '',
  is_system  INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),     -- the built-in Walk-in Customer
  is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX idx_customers_ident ON customers(name COLLATE NOCASE, phone) WHERE is_system = 0;
CREATE INDEX idx_customers_phone ON customers(phone);
INSERT INTO customers(name, is_system) VALUES ('Walk-in Customer', 1);

CREATE TABLE suppliers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  phone      TEXT NOT NULL DEFAULT '',
  address    TEXT NOT NULL DEFAULT '',
  notes      TEXT NOT NULL DEFAULT '',
  is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX idx_suppliers_ident ON suppliers(name COLLATE NOCASE, phone);

-- Money received from a customer (receipt), paid to a supplier (payment), or a balance adjustment.
CREATE TABLE party_vouchers (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  voucher_no       TEXT NOT NULL UNIQUE,
  kind             TEXT NOT NULL CHECK (kind IN ('receipt','payment','adjustment')),
  party_type       TEXT NOT NULL CHECK (party_type IN ('customer','supplier')),
  party_id         INTEGER NOT NULL,
  amount           INTEGER NOT NULL CHECK (amount > 0),
  direction        TEXT CHECK (direction IN ('increase','decrease')),     -- adjustments only
  method           TEXT CHECK (method IN ('cash','bank','other')),
  reference        TEXT,
  note             TEXT,
  entry_date       TEXT NOT NULL,
  journal_entry_id INTEGER REFERENCES journal_entries(id),
  status           TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','cancelled')),
  cancel_entry_id  INTEGER REFERENCES journal_entries(id),
  cancelled_at     TEXT, cancelled_by INTEGER REFERENCES users(id), cancel_reason TEXT,
  idempotency_key  TEXT UNIQUE,
  created_by       INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_pv_party ON party_vouchers(party_type, party_id);
CREATE TRIGGER pv_no_delete BEFORE DELETE ON party_vouchers BEGIN SELECT RAISE(ABORT, 'vouchers cannot be deleted; cancel them'); END;
CREATE TRIGGER pv_guard BEFORE UPDATE ON party_vouchers
WHEN NEW.voucher_no <> OLD.voucher_no OR NEW.amount <> OLD.amount OR NEW.party_id <> OLD.party_id OR NEW.party_type <> OLD.party_type
  OR NEW.kind <> OLD.kind OR NEW.entry_date <> OLD.entry_date OR OLD.status = 'cancelled'
BEGIN SELECT RAISE(ABORT, 'posted vouchers cannot be edited; cancel and re-issue'); END;

CREATE TABLE sales (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no       TEXT NOT NULL UNIQUE,
  idempotency_key  TEXT NOT NULL UNIQUE,                -- one key per bill on screen: pressing Save twice can never make two bills
  sale_date        TEXT NOT NULL CHECK (sale_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  sale_ts          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  customer_id      INTEGER NOT NULL REFERENCES customers(id),
  bill_type        TEXT NOT NULL CHECK (bill_type IN ('retail','wholesale')),
  subtotal         INTEGER NOT NULL CHECK (subtotal > 0),
  discount         INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
  total            INTEGER NOT NULL CHECK (total > 0),
  paid             INTEGER NOT NULL CHECK (paid >= 0),
  remaining        INTEGER NOT NULL CHECK (remaining >= 0),
  payment_method   TEXT NOT NULL CHECK (payment_method IN ('cash','bank','other','credit')),
  payment_ref      TEXT,
  cogs             INTEGER NOT NULL CHECK (cogs >= 0),   -- cost of the goods sold on this bill
  prev_balance     INTEGER NOT NULL,                     -- customer balance before / after, for the receipt
  new_balance      INTEGER NOT NULL,
  note             TEXT,
  status           TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','cancelled')),
  journal_entry_id INTEGER REFERENCES journal_entries(id),
  cancel_entry_id  INTEGER REFERENCES journal_entries(id),
  cancelled_at     TEXT, cancelled_by INTEGER REFERENCES users(id), cancel_reason TEXT,
  created_by       INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (paid + remaining = total),
  CHECK (discount <= subtotal),
  CHECK (total = subtotal - discount)
);
CREATE INDEX idx_sales_date ON sales(sale_date);
CREATE INDEX idx_sales_customer ON sales(customer_id, id);
CREATE TRIGGER sales_no_delete BEFORE DELETE ON sales BEGIN SELECT RAISE(ABORT, 'bills cannot be deleted; cancel them'); END;
CREATE TRIGGER sales_guard BEFORE UPDATE ON sales
WHEN NEW.invoice_no <> OLD.invoice_no OR NEW.total <> OLD.total OR NEW.subtotal <> OLD.subtotal OR NEW.discount <> OLD.discount
  OR NEW.paid <> OLD.paid OR NEW.remaining <> OLD.remaining OR NEW.customer_id <> OLD.customer_id OR NEW.cogs <> OLD.cogs
  OR NEW.sale_date <> OLD.sale_date OR NEW.bill_type <> OLD.bill_type OR OLD.status = 'cancelled'
BEGIN SELECT RAISE(ABORT, 'posted bills cannot be edited; cancel the bill and issue a new one'); END;

CREATE TABLE sale_items (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id         INTEGER NOT NULL REFERENCES sales(id),
  line_no         INTEGER NOT NULL CHECK (line_no BETWEEN 1 AND 100),
  product_id      INTEGER NOT NULL REFERENCES products(id),
  product_name    TEXT NOT NULL,                          -- snapshot, so old bills never change when a product is renamed
  unit            TEXT NOT NULL CHECK (unit IN ('piece','pack','carton','crate')),
  unit_qty        INTEGER NOT NULL CHECK (unit_qty > 0),
  unit_size       INTEGER NOT NULL CHECK (unit_size > 0), -- bottles in that unit when the bill was made
  bottles         INTEGER NOT NULL CHECK (bottles > 0),
  unit_price      INTEGER NOT NULL CHECK (unit_price >= 0),   -- paise per selected unit
  line_total      INTEGER NOT NULL CHECK (line_total >= 0),
  cost_per_bottle INTEGER NOT NULL CHECK (cost_per_bottle >= 0),
  line_cost       INTEGER NOT NULL CHECK (line_cost >= 0),
  UNIQUE (sale_id, line_no),
  CHECK (bottles = unit_qty * unit_size),
  CHECK (line_total = unit_qty * unit_price)
);
CREATE INDEX idx_si_sale ON sale_items(sale_id);
CREATE INDEX idx_si_product ON sale_items(product_id);
CREATE TRIGGER si_no_update BEFORE UPDATE ON sale_items BEGIN SELECT RAISE(ABORT, 'bill lines cannot be edited'); END;
CREATE TRIGGER si_no_delete BEFORE DELETE ON sale_items BEGIN SELECT RAISE(ABORT, 'bill lines cannot be deleted'); END;

INSERT INTO accounts(code,name,type,is_system) VALUES ('5300','Balance Adjustments and Write-offs','expense',1);
`;

module.exports = {
  version: 3,
  name: 'parties_sales',
  up(db) {
    db.exec(SQL);
    // Back-fill: Stage 2 recorded stock changes without accounting entries. Post them now (idempotent per movement).
    const { backfillStockAccounting } = require('../products');
    backfillStockAccounting(db);
  },
};
