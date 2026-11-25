'use strict';
/** Migration 006 - queue of records waiting to be sent to the owner's Google Sheet. */
module.exports = {
  version: 6, name: 'sync_outbox',
  sql: `
CREATE TABLE sync_outbox (
  entity     TEXT NOT NULL,
  entity_id  INTEGER NOT NULL,
  queued_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (entity, entity_id)
);
`,
};
