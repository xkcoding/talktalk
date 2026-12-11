// Namespace `store`, version 1 (design.md "Migration Plan"): receipts, audit, outbox, timers,
// leases, meta and the migration ledger. Audit rows are append-only and gapless in the database
// itself (INV-STORE-008), not only by convention.
import type { Migration } from "./migrate.ts";
import { OUTBOX_STATUSES } from "./types.ts";

const statuses = OUTBOX_STATUSES.map((status) => `'${status}'`).join(", ");

export const STORE_NAMESPACE = "store";

export const STORE_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE schema_migrations (
  namespace TEXT NOT NULL,
  version INTEGER NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (namespace, version)
) STRICT;

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE TABLE receipts (
  command_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  actor TEXT NOT NULL,
  digest TEXT NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  result TEXT NOT NULL,
  at TEXT NOT NULL
) STRICT;

CREATE TABLE audit (
  seq INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  command_id TEXT,
  actor TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT,
  reason TEXT,
  decider TEXT NOT NULL CHECK (length(decider) > 0),
  refs TEXT NOT NULL DEFAULT '{}'
) STRICT;

CREATE TRIGGER audit_gapless BEFORE INSERT ON audit
WHEN NEW.seq IS NOT (SELECT COALESCE(MAX(seq), 0) + 1 FROM audit)
BEGIN SELECT RAISE(ABORT, 'audit sequence must be gapless'); END;

CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit
BEGIN SELECT RAISE(ABORT, 'audit rows are append-only'); END;

CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
BEGIN SELECT RAISE(ABORT, 'audit rows are append-only'); END;

CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  effect_type TEXT NOT NULL,
  class TEXT NOT NULL CHECK (class IN ('idempotent', 'probeable', 'once')),
  payload TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  serial_key TEXT,
  preconditions TEXT NOT NULL,
  subject TEXT,
  status TEXT NOT NULL CHECK (status IN (${statuses})),
  phase TEXT NOT NULL DEFAULT 'run' CHECK (phase IN ('run', 'probe')),
  claim_epoch INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER,
  claimed_by TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  probe_errors INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  created_seq INTEGER NOT NULL UNIQUE,
  reason TEXT,
  result TEXT,
  evidence TEXT NOT NULL DEFAULT '[]',
  command_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX outbox_by_status ON outbox (status, next_at, created_seq);
CREATE INDEX outbox_by_serial_key ON outbox (serial_key, created_seq);

CREATE TABLE timers (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  armed INTEGER NOT NULL CHECK (armed IN (0, 1)),
  fired INTEGER NOT NULL DEFAULT 0 CHECK (fired IN (0, 1)),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE leases (
  name TEXT PRIMARY KEY,
  holder TEXT,
  epoch INTEGER NOT NULL,
  until_ms INTEGER NOT NULL,
  boot_id TEXT
) STRICT;
`,
  },
  {
    // Each arm of a timer id is a new generation; `timer.fired` is keyed by (id, generation), so a
    // firing that lost a race with a disarm never suppresses a later re-arm of the same id.
    version: 2,
    sql: "ALTER TABLE timers ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;",
  },
  {
    // Rows made unknown without their onUnknown hook, kept until the owning module acknowledges
    // them, so the owner learns of them even across a crash right after that commit (refs only).
    version: 3,
    sql: `CREATE TABLE unattended (
  effect_id TEXT PRIMARY KEY REFERENCES outbox (id),
  type TEXT NOT NULL,
  subject TEXT,
  code TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;`,
  },
  {
    // change core-store-extensions (one migration; no store v4 was ever released, see its design.md).
    // The receipt sequence (highest audit seq at the command's commit), returned again on duplicates.
    // Receipts written before v4 get the audit watermark at migration time: it covers every change of
    // every earlier command, and it is at least 1, as the protocol's Receipt requires.
    // `deleted_keys` holds the last version of every deleted state row or record (`entity` is the
    // entity or record kind): a re-inserted key continues from it, so an expectedVersion from an
    // earlier incarnation fails. It starts empty: no store before v4 could delete a row or record.
    version: 4,
    sql: `ALTER TABLE receipts ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
UPDATE receipts SET seq = MAX(1, (SELECT COALESCE(MAX(seq), 0) FROM audit));
CREATE TABLE deleted_keys (
  entity TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  PRIMARY KEY (entity, id)
) STRICT;`,
  },
];

/** Version a key gets on insert: one past its last deleted incarnation, else 1 (bind: entity, id). */
export const NEXT_VERSION_SQL = "(SELECT COALESCE(MAX(version), 0) + 1 FROM deleted_keys WHERE entity = ? AND id = ?)";

/** Remember a deleted key's last version (bind: entity, id, version). */
export const FENCE_DELETED_SQL = `INSERT INTO deleted_keys (entity, id, version) VALUES (?, ?, ?)
  ON CONFLICT (entity, id) DO UPDATE SET version = excluded.version`;

const TABLE_NAME = /^[a-z][a-z0-9_]{0,62}$/;

export function assertTableName(table: string): string {
  if (!TABLE_NAME.test(table)) throw new TypeError(`invalid table name "${table}" (lowercase, digits, underscore)`);
  return table;
}

/**
 * DDL for a module's state-table entity: the projection columns every state row carries
 * (`state, since, reason, as_of, version`) plus the module's fields as JSON. Use it in the
 * module's own migration; add indexes on `json_extract(fields, ...)` there as needed.
 */
export function entityTableSql(table: string): string {
  return `CREATE TABLE ${assertTableName(table)} (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK (version >= 1),
  state TEXT NOT NULL,
  since TEXT NOT NULL,
  reason TEXT,
  as_of TEXT NOT NULL,
  fields TEXT NOT NULL DEFAULT '{}'
) STRICT;`;
}

/**
 * DDL for a module's record kind (`registry.registerRecordKind`): id, version and `as_of` plus the
 * module's fields as JSON; no state columns. Use it in the module's own migration.
 */
export function recordTableSql(table: string): string {
  return `CREATE TABLE ${assertTableName(table)} (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK (version >= 1),
  as_of TEXT NOT NULL,
  fields TEXT NOT NULL DEFAULT '{}'
) STRICT;`;
}
