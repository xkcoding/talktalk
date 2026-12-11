// Released-schema fixture runner (INV-STORE-007): every `fixtures/*.sql` is a SQL dump of a database
// at a released schema version. The runner loads each into a fresh file, opens the store on it
// (which migrates it to the current schema) and checks that every row present before is present
// afterwards with equal content in its migrated form.
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { fakePorts } from "../../kernel/fakes.ts";
import { isRecord, Rec } from "../record.ts";
import type { Registry } from "../registry.ts";
import { Store } from "../store.ts";
import { tempDb } from "./fixture.ts";

const FIXTURES_DIR = path.join(import.meta.dir, "..", "fixtures");

type Row = Readonly<Record<string, unknown>>;
/**
 * Maps a pre-migration row of `table` to its expected migrated form (identity when absent); `before`
 * holds every table's pre-migration rows.
 */
export type RowTransforms = Readonly<Record<string, (row: Row, before: ReadonlyMap<string, Row[]>) => Row>>;

const literal = (value: unknown): string => {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value !== "string") throw new TypeError(`cannot dump a ${typeof value} column`);
  return `'${value.replaceAll("'", "''")}'`;
};

/** A deterministic SQL dump: tables, their rows, then indexes and triggers. */
export function dumpDatabase(file: string): string {
  const db = new Database(file, { create: false, strict: true });
  try {
    const objects = db
      .query(
        "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'table' DESC, name",
      )
      .all()
      .map((row) => new Rec(row));
    const out: string[] = [];
    for (const object of objects.filter((o) => o.str("type") === "table")) {
      out.push(`${object.str("sql")};`);
      for (const row of db
        .query(`SELECT * FROM ${object.str("name")} ORDER BY rowid`)
        .all()
        .filter(isRecord)) {
        out.push(
          `INSERT INTO ${object.str("name")} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(literal).join(", ")});`,
        );
      }
    }
    for (const object of objects.filter((o) => o.str("type") !== "table")) out.push(`${object.str("sql")};`);
    return `${out.join("\n")}\n`;
  } finally {
    db.close();
  }
}

function tableRows(file: string): Map<string, Row[]> {
  const db = new Database(file, { create: false, strict: true });
  try {
    const names = db
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => new Rec(row).str("name"));
    return new Map(
      names.map((name) => [name, db.query(`SELECT * FROM ${name} ORDER BY rowid`).all().filter(isRecord)]),
    );
  } finally {
    db.close();
  }
}

export interface FixtureResult {
  readonly fixture: string;
  /** The migrated copy. */
  readonly file: string;
  readonly rows: number;
  readonly preserved: number;
  readonly missing: readonly string[];
}

const same = (a: Row, b: Row): boolean => Bun.deepEquals(a, b, true);

/** Load, migrate and compare one fixture. */
export function runSchemaFixture(
  fixtureFile: string,
  registry: Registry,
  transforms: RowTransforms = MIGRATED_FORMS[path.basename(fixtureFile)] ?? {},
): FixtureResult {
  const file = tempDb();
  const loader = new Database(file, { create: true, strict: true });
  loader.transaction(() => loader.run(readFileSync(fixtureFile, "utf8")))();
  loader.close();
  const before = tableRows(file);
  Store.open({ path: file, registry, ports: fakePorts() }).close();
  const after = tableRows(file);
  let rows = 0;
  let preserved = 0;
  const missing: string[] = [];
  for (const [table, list] of before) {
    const migrated = after.get(table) ?? [];
    for (const [index, row] of list.entries()) {
      rows += 1;
      const expected = transforms[table]?.(row, before) ?? row;
      if (migrated.some((candidate) => same(candidate, expected))) preserved += 1;
      else missing.push(`${table}#${index}`);
    }
  }
  return { fixture: path.basename(fixtureFile), file, rows, preserved, missing };
}

/**
 * The migrated form of each released fixture's rows, per table, when a later migration changed it.
 * store v2 added `timers.generation` (default 0); store v4 added `receipts.seq`, backfilled with the
 * audit watermark at migration time (at least 1).
 */
const receiptSeq = (row: Row, before: ReadonlyMap<string, Row[]>): Row => ({
  ...row,
  seq: Math.max(1, ...(before.get("audit") ?? []).map((audit) => Number(audit["seq"]))),
});
const MIGRATED_FORMS: Readonly<Record<string, RowTransforms>> = {
  "store-v1.sql": { timers: (row) => ({ ...row, generation: 0 }), receipts: receiptSeq },
  "store-v2.sql": { receipts: receiptSeq },
  "store-v3.sql": { receipts: receiptSeq },
};

export function schemaFixtures(dir = FIXTURES_DIR): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .toSorted()
    .map((name) => path.join(dir, name));
}
