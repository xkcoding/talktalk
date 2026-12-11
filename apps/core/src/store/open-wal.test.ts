// INV-STORE-009 on a crashed WAL database: refusing to open must leave both the database file and
// its uncheckpointed -wal file byte-for-byte unchanged (a checkpoint on close would merge the WAL).
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";

import { fakePorts } from "../kernel/fakes.ts";
import { isStoreError } from "./errors.ts";
import { Registry } from "./registry.ts";
import { Store } from "./store.ts";
import { planFor, spawnCrash } from "./testing/faults.ts";

const sha = (file: string) =>
  existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : "absent";

async function crashedWalDatabase(): Promise<string> {
  const plan = planFor("pending");
  expect((await spawnCrash(plan)).signal).toBe("SIGKILL");
  expect(statSync(`${plan.path}-wal`).size).toBeGreaterThan(0);
  return plan.path;
}

function refusal(path: string, registry: Registry): unknown {
  try {
    Store.open({ path, registry, ports: fakePorts() }).close();
  } catch (error) {
    return error;
  }
  return undefined;
}

test.each([
  ["schema_too_new", () => new Registry()],
  [
    "migration_checksum_mismatch",
    () => {
      const registry = new Registry();
      registry.registerMigrations("fixture", [{ version: 1, sql: "CREATE TABLE fixture_tasks (id TEXT); -- edited" }]);
      return registry;
    },
  ],
] as const)(
  "INV-STORE-009: refusing a crashed WAL database with %s leaves the .db and -wal bytes unchanged",
  async (code, registry) => {
    const path = await crashedWalDatabase();
    const before = [sha(path), sha(`${path}-wal`)];
    expect(isStoreError(refusal(path, registry()), code)).toBe(true);
    expect([sha(path), sha(`${path}-wal`)]).toEqual(before);
  },
);
