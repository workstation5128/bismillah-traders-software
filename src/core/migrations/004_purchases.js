'use strict';
/** Migration 004 - Purchases and purchase returns, inventory revaluation account. */
module.exports = {
  version: 4,
  name: 'purchases',
  sql: `
INSERT INTO accounts(code,name,type,is_system) VALUES ('5210','Inventory Revaluation','expense',1);
INSERT INTO doc_sequences(name,prefix,next_no,pad) VALUES ('purchase_return','PR-',1,4);

CREATE TABLE purchases (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_no          TEXT NOT NULL UNIQUE,
  kind                 TEXT NOT NULL DEFAULT 'purchase' CHECK (kind IN ('purchase','return')),
  supplier_invoice_no  TEXT NOT NULL DEFAULT '',
  purchase_date        TEXT NOT NULL CHECK (purchase_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  supplier_id          INTEGER NOT NULL REFERENCES suppliers(id),
  subtotal             INTEGER NOT NULL CHECK (subtotal > 0),
  paid                 INTEGER NOT NULL CHECK (paid >= 0),         -- purchase: paid to supplier; return: refund received from supplier
  remaining            INTEGER NOT NULL CHECK (remaining >= 0),
  payment_method       TEXT NOT NULL CHECK (payment_method IN ('cash','bank','other','credit')),
  payment_ref          TEXT,
  note                 TEXT,
  update_cost          INTEGER NOT NULL DEFAULT 1 CHECK (update_cost IN (0,1)),
  status               TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','cancelled')),
  journal_entry_id     INTEGER REFERENCES journal_entries(id),
  cancel_entry_id      INTEGER REFERENCES journal_entries(id),
  cancelled_at         TEXT, cancelled_by INTEGER REFERENCES users(id), cancel_reason TEXT,
  idempotency_key      TEXT NOT NULL UNIQUE,
  created_by           INTEGER REFERENCES users(id),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (paid + remaining = subtotal)
);
CREATE INDEX idx_purchases_date ON purchases(purchase_date);
CREATE INDEX idx_purchases_supplier ON purchases(supplier_id, id);
CREATE TRIGGER purchases_no_delete BEFORE DELETE ON purchases BEGIN SELECT RAISE(ABORT, 'purchases cannot be deleted; cancel them'); END;
CREATE TRIGGER purchases_guard BEFORE UPDATE ON purchases
WHEN NEW.purchase_no <> OLD.purchase_no OR NEW.subtotal <> OLD.subtotal OR NEW.paid <> OLD.paid OR NEW.remaining <> OLD.remaining
  OR NEW.supplier_id <> OLD.supplier_id OR NEW.purchase_date <> OLD.purchase_date OR NEW.kind <> OLD.kind OR OLD.status = 'cancelled'
BEGIN SELECT RAISE(ABORT, 'posted purchases cannot be edited; cancel and enter again'); END;

CREATE TABLE purchase_items (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id     INTEGER NOT NULL REFERENCES purchases(id),
  line_no         INTEGER NOT NULL CHECK (line_no BETWEEN 1 AND 100),
  product_id      INTEGER NOT NULL REFERENCES products(id),
  product_name    TEXT NOT NULL,
  unit            TEXT NOT NULL CHECK (unit IN ('piece','pack','carton','crate')),
  unit_qty        INTEGER NOT NULL CHECK (unit_qty > 0),
  unit_size       INTEGER NOT NULL CHECK (unit_size > 0),
  bottles         INTEGER NOT NULL CHECK (bottles > 0),
  cost_per_bottle INTEGER NOT NULL CHECK (cost_per_bottle > 0),    -- paise, per single bottle
  line_total      INTEGER NOT NULL CHECK (line_total > 0),
  UNIQUE (purchase_id, line_no),
  CHECK (bottles = unit_qty * unit_size),
  CHECK (line_total = bottles * cost_per_bottle)
);
CREATE INDEX idx_pi_purchase ON purchase_items(purchase_id);
CREATE INDEX idx_pi_product ON purchase_items(product_id);
CREATE TRIGGER pi_no_update BEFORE UPDATE ON purchase_items BEGIN SELECT RAISE(ABORT, 'purchase lines cannot be edited'); END;
CREATE TRIGGER pi_no_delete BEFORE DELETE ON purchase_items BEGIN SELECT RAISE(ABORT, 'purchase lines cannot be deleted'); END;
`,
};
