// Namespaced forward-only migrations (design.md D3). Every namespace is checked before anything is
// written: a recorded checksum that no longer matches, or a version (or namespace) the binary does
// not know, refuses to open (INV-STORE-009). A backup (`VACUUM INTO`) is taken once before the first
// pending migration; each migration runs in its own transaction.
import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";

import { StoreError } from "./errors.ts";
import { Rec } from "./record.ts";

interface MigrationDb {
  run(sql: string, ...params: readonly (string | number | null)[]): void;
}

/** Prefer `sql`; `up` is for data rewrites SQL cannot express (its source text is the checksum input). */
export interface Migration {
  readonly version: number;
  readonly sql?: string;
  readonly up?: (db: MigrationDb) => void;
}

export interface MigrationSet {
  readonly namespace: string;
  readonly migrations: readonly Migration[];
}

interface AppliedMigration {
  readonly namespace: string;
  readonly version: number;
}

export interface MigrationReport {
  readonly applied: readonly AppliedMigration[];
  readonly backup: string | undefined;
}

export function migrationChecksum(migration: Migration): string {
  const source = migration.sql ?? migration.up?.toString() ?? "";
  return createHash("sha256").update(source).digest("hex");
}

/** Versions must be 1..n without gaps and each migration must have exactly one of `sql` / `up`. */
export function validateMigrationSet(set: MigrationSet): void {
  set.migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new TypeError(`${set.namespace}: migration ${index + 1} has version ${migration.version}`);
    }
    if ((migration.sql === undefined) === (migration.up === undefined)) {
      throw new TypeError(`${set.namespace} v${migration.version}: give exactly one of sql or up`);
    }
  });
}

interface Recorded {
  readonly namespace: string;
  readonly version: number;
  readonly checksum: string;
}

function recorded(db: Database): Recorded[] {
  const ledger = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (ledger === null) return [];
  return db
    .query("SELECT namespace, version, checksum FROM schema_migrations ORDER BY namespace, version")
    .all()
    .map((row) => {
      const rec = new Rec(row);
      return { namespace: rec.str("namespace"), version: rec.num("version"), checksum: rec.str("checksum") };
    });
}

function verify(sets: readonly MigrationSet[], rows: readonly Recorded[]): void {
  for (const row of rows) {
    const set = sets.find((candidate) => candidate.namespace === row.namespace);
    const known = set?.migrations[row.version - 1];
    if (set === undefined || known === undefined) {
      throw new StoreError(
        "schema_too_new",
        `database has ${row.namespace} v${row.version}, newer than this binary knows`,
        { namespace: row.namespace, version: row.version, known: set?.migrations.length ?? 0 },
      );
    }
    if (migrationChecksum(known) !== row.checksum) {
      throw new StoreError(
        "migration_checksum_mismatch",
        `${row.namespace} v${row.version} changed after it was applied`,
        {
          namespace: row.namespace,
          version: row.version,
        },
      );
    }
  }
}

function backupPath(path: string, stamp: number): string {
  let candidate = `${path}.pre-migration-${stamp}.bak`;
  for (let n = 1; existsSync(candidate); n += 1) candidate = `${path}.pre-migration-${stamp}-${n}.bak`;
  return candidate;
}

function hasTables(db: Database): boolean {
  return db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get() !== null;
}

/** Refuse (`schema_too_new`, `migration_checksum_mismatch`) without writing; safe on a read-only connection. */
export function verifyMigrations(db: Database, sets: readonly MigrationSet[]): void {
  sets.forEach(validateMigrationSet);
  verify(sets, recorded(db));
}

export function migrate(
  db: Database,
  sets: readonly MigrationSet[],
  options: { readonly path: string; readonly nowMs: number; readonly at: string },
): MigrationReport {
  sets.forEach(validateMigrationSet);
  const rows = recorded(db);
  verify(sets, rows);
  const pending: { set: MigrationSet; migration: Migration }[] = [];
  for (const set of sets) {
    const done = rows.filter((row) => row.namespace === set.namespace).length;
    for (const migration of set.migrations.slice(done)) pending.push({ set, migration });
  }
  if (pending.length === 0) return { applied: [], backup: undefined };

  let backup: string | undefined;
  if (hasTables(db)) {
    backup = backupPath(options.path, options.nowMs);
    db.query("VACUUM INTO ?").run(backup);
  }
  const applied: AppliedMigration[] = [];
  for (const { set, migration } of pending) {
    try {
      db.transaction(() => {
        if (migration.sql !== undefined) db.run(migration.sql);
        else migration.up?.({ run: (sql, ...params) => void db.query(sql).run(...params) });
        db.query("INSERT INTO schema_migrations (namespace, version, checksum, applied_at) VALUES (?, ?, ?, ?)").run(
          set.namespace,
          migration.version,
          migrationChecksum(migration),
          options.at,
        );
      }).immediate();
    } catch (error) {
      throw new StoreError(
        "migration_failed",
        `${set.namespace} v${migration.version} failed: ${error instanceof Error ? error.message : String(error)}`,
        { namespace: set.namespace, version: migration.version, ...(backup === undefined ? {} : { backup }) },
        { cause: error },
      );
    }
    applied.push({ namespace: set.namespace, version: migration.version });
  }
  return { applied, backup };
}
