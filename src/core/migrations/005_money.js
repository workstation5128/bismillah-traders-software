'use strict';
/** Migration 005 - Expenses, bank and cash accounts, treasury transactions, general vouchers, month closing. */
const SQL = `
INSERT INTO doc_sequences(name,prefix,next_no,pad) VALUES ('treasury','TR-',1,4);

CREATE TABLE expense_categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  account_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id),
  is_system  INTEGER NOT NULL DEFAULT 0,
  is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE expenses (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  voucher_no       TEXT NOT NULL UNIQUE,
  expense_date     TEXT NOT NULL CHECK (expense_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  category_id      INTEGER NOT NULL REFERENCES expense_categories(id),
  description      TEXT NOT NULL,
  amount           INTEGER NOT NULL CHECK (amount > 0),
  method           TEXT NOT NULL CHECK (method IN ('cash','bank','other')),
  bank_account_id  INTEGER,
  reference        TEXT,
  journal_entry_id INTEGER REFERENCES journal_entries(id),
  status           TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','cancelled')),
  cancel_entry_id  INTEGER REFERENCES journal_entries(id),
  cancelled_at     TEXT, cancelled_by INTEGER REFERENCES users(id), cancel_reason TEXT,
  idempotency_key  TEXT NOT NULL UNIQUE,
  created_by       INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_expenses_date ON expenses(expense_date);
CREATE TRIGGER expenses_no_delete BEFORE DELETE ON expenses BEGIN SELECT RAISE(ABORT, 'expenses cannot be deleted; cancel them'); END;
CREATE TRIGGER expenses_guard BEFORE UPDATE ON expenses
WHEN NEW.voucher_no <> OLD.voucher_no OR NEW.amount <> OLD.amount OR NEW.category_id <> OLD.category_id OR NEW.expense_date <> OLD.expense_date OR OLD.status = 'cancelled'
BEGIN SELECT RAISE(ABORT, 'posted expenses cannot be edited; cancel and enter again'); END;

CREATE TABLE bank_accounts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  account_no TEXT NOT NULL DEFAULT '',
  account_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id),
  is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Movements between the shop's own accounts (never income or expense, except bank charges).
CREATE TABLE money_transactions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  voucher_no       TEXT NOT NULL UNIQUE,
  kind             TEXT NOT NULL CHECK (kind IN ('opening','deposit','withdrawal','transfer','charge')),
  from_code        TEXT, to_code TEXT,
  amount           INTEGER NOT NULL CHECK (amount > 0),
  entry_date       TEXT NOT NULL,
  reference        TEXT, note TEXT,
  journal_entry_id INTEGER REFERENCES journal_entries(id),
  status           TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','cancelled')),
  cancel_entry_id  INTEGER REFERENCES journal_entries(id),
  cancelled_at     TEXT, cancelled_by INTEGER REFERENCES users(id), cancel_reason TEXT,
  idempotency_key  TEXT NOT NULL UNIQUE,
  created_by       INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER mt_no_delete BEFORE DELETE ON money_transactions BEGIN SELECT RAISE(ABORT, 'transactions cannot be deleted; cancel them'); END;
CREATE TRIGGER mt_guard BEFORE UPDATE ON money_transactions
WHEN NEW.voucher_no <> OLD.voucher_no OR NEW.amount <> OLD.amount OR NEW.kind <> OLD.kind OR NEW.entry_date <> OLD.entry_date OR OLD.status = 'cancelled'
BEGIN SELECT RAISE(ABORT, 'posted transactions cannot be edited; cancel and enter again'); END;

-- Payment, receipt and journal vouchers for anything that is not a customer or supplier.
CREATE TABLE gen_vouchers (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  voucher_no       TEXT NOT NULL UNIQUE,
  kind             TEXT NOT NULL CHECK (kind IN ('payment','receipt','journal')),
  entry_date       TEXT NOT NULL,
  description      TEXT NOT NULL,
  reference        TEXT,
  amount           INTEGER NOT NULL CHECK (amount > 0),
  method           TEXT CHECK (method IN ('cash','bank','other')),
  journal_entry_id INTEGER REFERENCES journal_entries(id),
  status           TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','cancelled')),
  cancel_entry_id  INTEGER REFERENCES journal_entries(id),
  cancelled_at     TEXT, cancelled_by INTEGER REFERENCES users(id), cancel_reason TEXT,
  idempotency_key  TEXT NOT NULL UNIQUE,
  created_by       INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER gv_no_delete BEFORE DELETE ON gen_vouchers BEGIN SELECT RAISE(ABORT, 'vouchers cannot be deleted; cancel them'); END;
CREATE TRIGGER gv_guard BEFORE UPDATE ON gen_vouchers
WHEN NEW.voucher_no <> OLD.voucher_no OR NEW.amount <> OLD.amount OR NEW.kind <> OLD.kind OR NEW.entry_date <> OLD.entry_date OR OLD.status = 'cancelled'
BEGIN SELECT RAISE(ABORT, 'posted vouchers cannot be edited; cancel and enter again'); END;

-- A closed month is locked: nothing can be posted into it until an administrator reopens it.
CREATE TABLE month_closings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  month         TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  status        TEXT NOT NULL CHECK (status IN ('closed','reopened')),
  snapshot      TEXT NOT NULL,
  closed_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_by     INTEGER REFERENCES users(id),
  reopened_at   TEXT, reopened_by INTEGER REFERENCES users(id), reopen_reason TEXT
);
CREATE UNIQUE INDEX idx_one_active_closing ON month_closings(month) WHERE status = 'closed';
CREATE TRIGGER mc_no_delete BEFORE DELETE ON month_closings BEGIN SELECT RAISE(ABORT, 'closing records cannot be deleted'); END;
CREATE TRIGGER mc_guard BEFORE UPDATE ON month_closings
WHEN NEW.month <> OLD.month OR NEW.snapshot <> OLD.snapshot OR NEW.closed_at <> OLD.closed_at OR OLD.status = 'reopened'
BEGIN SELECT RAISE(ABORT, 'a closing snapshot cannot be edited'); END;
`;
const CATEGORIES = ['Shop rent', 'Electricity', 'Employee salaries', 'Fuel', 'Vehicle expenses', 'Loading / unloading', 'Transport', 'Maintenance', 'Telephone / internet', 'Bank charges', 'Miscellaneous'];
module.exports = {
  version: 5, name: 'money',
  up(db) {
    db.exec(SQL);
    CATEGORIES.forEach((name, i) => {
      const code = String(6001 + i);
      const acc = db.run(`INSERT INTO accounts(code,name,type,is_system) VALUES (?,?,'expense',1)`, code, name).lastInsertRowid;
      db.run('INSERT INTO expense_categories(name,account_id,is_system) VALUES (?,?,1)', name, acc);
    });
  },
};
