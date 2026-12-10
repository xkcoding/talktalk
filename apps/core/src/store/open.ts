// Opening the database (design.md D2; spec "Single writer with full durability", "Integrity check
// before use"): writer lock, integrity check before any write, durability pragmas read back. On any
// failure the file is left exactly as found: never repaired, recreated or deleted (INV-STORE-009).
import { Database } from "bun:sqlite";

import { isBusy, isCorruption, StoreError } from "./errors.ts";
import { Rec } from "./record.ts";
import type { StoreHooks } from "./sql.ts";

export interface OpenedDatabase {
  readonly path: string;
  readonly db: Database;
  close(): void;
}

/**
 * The single-writer lock: `<db>.lock`, a SQLite file held in exclusive locking mode for the life
 * of the connection. The OS releases it when the process dies, so a crash never leaves a stale lock.
 */
function acquireLock(path: string): Database {
  const lockPath = `${path}.lock`;
  const lock = new Database(lockPath, { create: true });
  try {
    lock.run("PRAGMA busy_timeout = 0");
    lock.run("PRAGMA locking_mode = EXCLUSIVE");
    lock.run("BEGIN EXCLUSIVE");
    lock.run("COMMIT");
    return lock;
  } catch (error) {
    lock.close();
    if (isBusy(error))
      throw new StoreError("store_locked", `another store holds the writer lock for ${path}`, { path });
    throw error;
  }
}

function checkIntegrity(db: Database, path: string): void {
  let problems: string[];
  try {
    problems = db
      .query("PRAGMA integrity_check")
      .all()
      .map((row) => String(new Rec(row).first()));
  } catch (error) {
    if (isCorruption(error)) {
      throw new StoreError("store_corrupt", `integrity check failed for ${path}`, { path, problems: [String(error)] });
    }
    throw error;
  }
  if (problems.length !== 1 || problems[0] !== "ok") {
    throw new StoreError("store_corrupt", `integrity check failed for ${path}`, {
      path,
      problems: problems.slice(0, 5),
    });
  }
}

interface Pragma {
  readonly name: string;
  readonly set: string;
  readonly expect: string | number;
}

function pragmas(volatile: boolean): readonly Pragma[] {
  const sync = volatile ? { set: "OFF", expect: 0 } : { set: "FULL", expect: 2 };
  const fsync = volatile ? { set: "OFF", expect: 0 } : { set: "ON", expect: 1 };
  return [
    { name: "journal_mode", set: "WAL", expect: "wal" },
    { name: "synchronous", ...sync },
    { name: "fullfsync", ...fsync },
    { name: "checkpoint_fullfsync", ...fsync },
    { name: "foreign_keys", set: "ON", expect: 1 },
  ];
}

function readPragma(db: Database, name: string): unknown {
  return Rec.from(db.query(`PRAGMA ${name}`).get())?.first();
}

function configure(db: Database, path: string, hooks: StoreHooks): void {
  db.run("PRAGMA busy_timeout = 0");
  for (const pragma of pragmas(hooks.volatileForTests === true)) {
    db.run(`PRAGMA ${pragma.name} = ${pragma.set}`);
    const raw = readPragma(db, pragma.name);
    const actual = hooks.readPragma === undefined ? raw : hooks.readPragma(pragma.name, raw);
    if (actual !== pragma.expect) {
      throw new StoreError(
        "store_misconfigured",
        `PRAGMA ${pragma.name} reads ${String(actual)}, expected ${pragma.expect}`,
        {
          path,
          pragma: pragma.name,
          expected: pragma.expect,
          actual: String(actual),
        },
      );
    }
  }
}

/** Open `path` as the single writer. Throws `store_locked`, `store_corrupt` or `store_misconfigured`. */
export function openDatabase(path: string, hooks: StoreHooks = {}): OpenedDatabase {
  const lock = acquireLock(path);
  let db: Database | undefined;
  try {
    try {
      db = new Database(path, { create: true, strict: true });
      checkIntegrity(db, path);
    } catch (error) {
      if (isCorruption(error)) {
        throw new StoreError(
          "store_corrupt",
          `cannot read ${path}`,
          { path, problems: [String(error)] },
          { cause: error },
        );
      }
      throw error;
    }
    configure(db, path, hooks);
  } catch (error) {
    db?.close();
    lock.close();
    throw error;
  }
  const opened = db;
  return {
    path,
    db: opened,
    close() {
      opened.close();
      lock.close();
    },
  };
}

/** A second connection for snapshot reads (WAL readers never block the writer). */
export function openReader(path: string): Database {
  const reader = new Database(path, { create: false, strict: true });
  reader.run("PRAGMA query_only = 1");
  return reader;
}
