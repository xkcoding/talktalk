import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { fakePorts } from "../kernel/fakes.ts";
import { isStoreError } from "./errors.ts";
import { migrationChecksum, type Migration } from "./migrate.ts";
import { Registry } from "./registry.ts";
import { Store } from "./store.ts";
import { commitWrites, createTask, fakeStore, fixtureRegistry, query, tempDb } from "./testing/fixture.ts";
import { dumpDatabase, runSchemaFixture, schemaFixtures } from "./testing/schema-fixtures.ts";

const M1: Migration = { version: 1, sql: "CREATE TABLE dispatch_a (id TEXT PRIMARY KEY);" };
const M2: Migration = {
  version: 2,
  sql: "CREATE TABLE dispatch_b (id TEXT PRIMARY KEY); INSERT INTO dispatch_a VALUES ('kept');",
};

function open(file: string, migrations: readonly Migration[]): Store {
  const registry = new Registry();
  registry.registerMigrations("dispatch", migrations);
  return Store.open({ path: file, registry, ports: fakePorts() });
}

function openError(file: string, migrations: readonly Migration[]): unknown {
  try {
    open(file, migrations).close();
  } catch (error) {
    return error;
  }
  return undefined;
}

const recorded = (file: string) =>
  query(file, "SELECT version, checksum FROM schema_migrations WHERE namespace = 'dispatch' ORDER BY version");
const tables = (file: string) =>
  query(file, "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'dispatch_%' ORDER BY name").map(
    (row) => row["name"],
  );
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

describe("namespaced forward-only migrations", () => {
  test("pending migrations apply once, in order, after a backup copy", () => {
    const file = tempDb();
    open(file, [M1]).close();
    const store = open(file, [M1, M2]);
    expect(store.migrations.applied).toEqual([{ namespace: "dispatch", version: 2 }]);
    const backup = store.migrations.backup ?? "";
    store.close();
    expect(existsSync(backup)).toBe(true);
    expect(query(backup, "SELECT name FROM sqlite_master WHERE name = 'dispatch_b'")).toEqual([]);
    expect(recorded(file)).toEqual([
      { version: 1, checksum: migrationChecksum(M1) },
      { version: 2, checksum: migrationChecksum(M2) },
    ]);
    const again = open(file, [M1, M2]);
    expect(again.migrations).toEqual({ applied: [], backup: undefined });
    again.close();
  });

  test("INV-STORE-009: an edited migration is refused with migration_checksum_mismatch and no migration runs", () => {
    const file = tempDb();
    open(file, [M1]).close();
    const error = openError(file, [{ version: 1, sql: `${M1.sql} -- edited` }, M2]);
    expect(isStoreError(error, "migration_checksum_mismatch")).toBe(true);
    expect(tables(file)).toEqual(["dispatch_a"]);
    expect(recorded(file)).toHaveLength(1);
  });

  test("INV-STORE-009: a database newer than the binary is refused with schema_too_new and nothing is written", () => {
    const file = tempDb();
    open(file, [M1, M2]).close();
    const before = sha(file);
    expect(isStoreError(openError(file, [M1]), "schema_too_new")).toBe(true);
    expect(sha(file)).toBe(before);
    expect(recorded(file)).toHaveLength(2);
  });

  test("a migration failing on its third statement rolls back and leaves the previous schema", () => {
    const file = tempDb();
    open(file, [M1]).close();
    const broken: Migration = {
      version: 2,
      sql: "CREATE TABLE dispatch_c (x); INSERT INTO dispatch_c VALUES (1); INSERT INTO missing VALUES (1);",
    };
    const error = openError(file, [M1, broken]);
    expect(isStoreError(error, "migration_failed")).toBe(true);
    expect(tables(file)).toEqual(["dispatch_a"]);
    expect(recorded(file).map((row) => row["version"])).toEqual([1]);
  });

  test("registration rejects gaps and a namespace registered twice", () => {
    const registry = new Registry();
    expect(() => registry.registerMigrations("x", [{ version: 2, sql: "SELECT 1" }])).toThrow(TypeError);
    registry.registerMigrations("y", [M1]);
    expect(() => registry.registerMigrations("y", [M1])).toThrow(TypeError);
    expect(() => registry.registerMigrations("store", [M1])).toThrow(TypeError);
  });
});

describe("released-schema fixtures", () => {
  test("INV-STORE-007: migrating every released schema fixture preserves every row", () => {
    const fixtures = schemaFixtures();
    expect(fixtures.length).toBeGreaterThan(0);
    for (const fixture of fixtures) {
      const result = runSchemaFixture(fixture, fixtureRegistry().registry);
      expect(result.missing).toEqual([]);
      expect(result.preserved).toBe(result.rows);
      expect(result.rows).toBeGreaterThan(20);
    }
  });

  test("a row the migration lost is reported by the fixture runner", () => {
    const fixture = schemaFixtures().at(-1) ?? "";
    const result = runSchemaFixture(fixture, fixtureRegistry().registry, {
      fixture_tasks: (row) => ({ ...row, state: "renamed" }),
    });
    expect(result.missing).toEqual(["fixture_tasks#0", "fixture_tasks#1"]);
  });

  test("store v4 on the released v3 fixture: one migration backfills receipts and starts the version fence", async () => {
    const v3 = schemaFixtures().find((file) => file.endsWith("store-v3.sql")) ?? "";
    const { file } = runSchemaFixture(v3, fixtureRegistry().registry);
    const versions = query(file, "SELECT version FROM schema_migrations WHERE namespace = 'store' ORDER BY version");
    expect(versions.map((row) => row["version"])).toEqual([1, 2, 3, 4]);
    expect(query(file, "SELECT DISTINCT seq FROM receipts")).toEqual([{ seq: 8 }]);
    const { store } = fakeStore(1, { path: file });
    const remove = await commitWrites(store, {
      changes: [{ op: "delete", entity: "task", id: "task_b", expectedVersion: 1, decider: "rule:test.remove" }],
    });
    expect(remove.ok).toBe(true);
    await commitWrites(store, createTask("task_b"));
    expect(store.snapshot(["tasks"]).rows.find((row) => row.id === "task_b")?.version).toBe(2);
    store.close();
  });

  test("the fixture at the current schema dumps back to the same text after opening", () => {
    const fixture = schemaFixtures().at(-1) ?? "";
    expect(fixture.endsWith("store-v4.sql")).toBe(true);
    const { file } = runSchemaFixture(fixture, fixtureRegistry().registry);
    expect(dumpDatabase(file)).toBe(readFileSync(fixture, "utf8"));
  });
});
