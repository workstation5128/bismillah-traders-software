'use strict';
/** Customer-wise reusable empty bottles and crates. Append-only audit trail. */
const SQL = `
CREATE TABLE returnable_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  movement_no TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  sale_id INTEGER REFERENCES sales(id),
  reversal_of INTEGER UNIQUE REFERENCES returnable_movements(id),
  item_type TEXT NOT NULL CHECK(item_type IN ('bottle','crate')),
  action TEXT NOT NULL CHECK(action IN ('given','returned','opening')),
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  movement_date TEXT NOT NULL CHECK(movement_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_returnables_customer_date ON returnable_movements(customer_id, movement_date, id);
CREATE INDEX idx_returnables_type_date ON returnable_movements(item_type, movement_date);
CREATE TRIGGER returnables_no_update BEFORE UPDATE ON returnable_movements BEGIN SELECT RAISE(ABORT, 'returnable movements are permanent; add a correcting movement'); END;
CREATE TRIGGER returnables_no_delete BEFORE DELETE ON returnable_movements BEGIN SELECT RAISE(ABORT, 'returnable movements cannot be deleted'); END;
`;
module.exports = { version: 8, name: 'customer_returnables', sql: SQL };
