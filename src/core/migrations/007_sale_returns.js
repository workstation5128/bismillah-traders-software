'use strict';
/**
 * Migration 007 - Partial sales returns. Bills stay immutable. Each return is its own record.
 * Views give reports the NET figures (bill minus returns), so every report agrees with the accounts.
 */
module.exports = {
  version: 7,
  name: 'sale_returns',
  sql: `
INSERT INTO doc_sequences(name,prefix,next_no,pad) VALUES ('sale_return','SR-',1,4);

CREATE TABLE sale_returns (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  return_no        TEXT NOT NULL UNIQUE,
  sale_id          INTEGER NOT NULL REFERENCES sales(id),
  return_date      TEXT NOT NULL,
  gross_value      INTEGER NOT NULL CHECK (gross_value > 0),   -- value at the bill's unit prices
  net_value        INTEGER NOT NULL CHECK (net_value > 0),     -- after the bill's discount, in proportion
  cost_value       INTEGER NOT NULL CHECK (cost_value >= 0),
  refund           INTEGER NOT NULL DEFAULT 0 CHECK (refund >= 0),
  reason           TEXT NOT NULL,
  journal_entry_id INTEGER REFERENCES journal_entries(id),
  idempotency_key  TEXT NOT NULL UNIQUE,
  created_by       INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_sr_sale ON sale_returns(sale_id);

CREATE TABLE sale_return_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id    INTEGER NOT NULL REFERENCES sale_returns(id),
  sale_item_id INTEGER NOT NULL REFERENCES sale_items(id),
  bottles      INTEGER NOT NULL CHECK (bottles > 0),
  line_value   INTEGER NOT NULL CHECK (line_value >= 0),
  line_cost    INTEGER NOT NULL CHECK (line_cost >= 0)
);
CREATE INDEX idx_sri_item ON sale_return_items(sale_item_id);
CREATE TRIGGER sr_guard BEFORE UPDATE ON sale_returns
WHEN OLD.journal_entry_id IS NOT NULL OR NEW.return_no <> OLD.return_no OR NEW.sale_id <> OLD.sale_id
  OR NEW.gross_value <> OLD.gross_value OR NEW.net_value <> OLD.net_value OR NEW.cost_value <> OLD.cost_value
BEGIN SELECT RAISE(ABORT, 'returns cannot be edited'); END;
CREATE TRIGGER sr_no_delete BEFORE DELETE ON sale_returns BEGIN SELECT RAISE(ABORT, 'returns cannot be deleted'); END;
CREATE TRIGGER sri_no_update BEFORE UPDATE ON sale_return_items BEGIN SELECT RAISE(ABORT, 'return lines cannot be edited'); END;
CREATE TRIGGER sri_no_delete BEFORE DELETE ON sale_return_items BEGIN SELECT RAISE(ABORT, 'return lines cannot be deleted'); END;

CREATE VIEW sale_items_net AS
SELECT i.id, i.sale_id, i.line_no, i.product_id, i.product_name, i.unit, i.unit_qty, i.unit_size,
       i.bottles - COALESCE(r.b, 0) AS bottles, i.unit_price,
       i.line_total - COALESCE(r.v, 0) AS line_total, i.cost_per_bottle, i.line_cost - COALESCE(r.c, 0) AS line_cost
  FROM sale_items i
  LEFT JOIN (SELECT sale_item_id, SUM(bottles) b, SUM(line_value) v, SUM(line_cost) c FROM sale_return_items GROUP BY sale_item_id) r
    ON r.sale_item_id = i.id;

CREATE VIEW sales_net AS
SELECT x.id, x.invoice_no, x.sale_date, x.sale_ts, x.customer_id, x.bill_type, x.payment_method, x.status, x.created_by,
       x.subtotal_net AS subtotal, x.discount_net AS discount, x.total_net AS total,
       x.total_net - x.remaining_net AS paid, x.remaining_net AS remaining, x.cogs_net AS cogs
  FROM (
    SELECT s.id, s.invoice_no, s.sale_date, s.sale_ts, s.customer_id, s.bill_type, s.payment_method, s.status, s.created_by,
           s.subtotal - COALESCE(r.gv, 0) AS subtotal_net,
           s.discount - (COALESCE(r.gv, 0) - COALESCE(r.nv, 0)) AS discount_net,
           s.total - COALESCE(r.nv, 0) AS total_net,
           MAX(0, s.remaining - COALESCE(r.nv, 0)) AS remaining_net,
           s.cogs - COALESCE(r.cv, 0) AS cogs_net
      FROM sales s
      LEFT JOIN (SELECT sale_id, SUM(gross_value) gv, SUM(net_value) nv, SUM(cost_value) cv FROM sale_returns GROUP BY sale_id) r
        ON r.sale_id = s.id
  ) x;
`,
};
