import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { failure } from "./errors.ts";
import { fakeStore, fixtureRegistry, query, createTask, effect, FX } from "./testing/fixture.ts";
import { dumpDatabase } from "./testing/schema-fixtures.ts";
import type { Accepted, Decision, JsonValue } from "./types.ts";

const SECRET = "canary-value-for-persist-filter";

function secretStore() {
  const fixture = fixtureRegistry();
  fixture.registry.registerPersistFilter((value) => value.includes(SECRET));
  return fakeStore(1, { fixture });
}

const base: Accepted<JsonValue> = { result: null };

test.each<[string, Decision<JsonValue>]>([
  ["effects[0].payload.token", { ...base, effects: [{ ...effect(FX.once, "dk"), payload: { token: SECRET } }] }],
  [
    "changes[0].fields.note",
    {
      ...base,
      changes: [
        {
          op: "insert",
          entity: "task",
          id: "task_a",
          state: "queued",
          fields: { note: `key ${SECRET}` },
          decider: "rule:t",
        },
      ],
    },
  ],
  [
    "audit[0].refs.header",
    {
      ...base,
      ...createTask("task_a"),
      audit: [{ entity: "x", id: "y", decider: "rule:t", refs: { header: SECRET } }],
    },
  ],
  ["effects[0].dedupeKey", { ...base, effects: [{ ...effect(FX.once, "dk"), dedupeKey: SECRET }] }],
  [
    "timers[0].subject",
    { ...base, timers: [{ op: "arm", id: "timer_a", kind: "fixture", subject: SECRET, dueAt: 1 }] },
  ],
  ["leases[0].holder", { ...base, leases: [{ op: "acquire", name: "lease_a", holder: SECRET, ttlMs: 10 }] }],
  ["result.echo[0]", { result: { echo: [SECRET] } }],
  ["reject.message", { reject: failure("gate_refused", `refused ${SECRET}`) }],
])("a secret in %s refuses the whole write, naming the field and never the value", async (field, decision) => {
  const { store, path } = secretStore();
  const outcome = await store.commit(
    { commandId: store.ports.ids.id("cmd"), name: "test.secret", args: {}, actor: "owner" },
    () => decision,
  );
  expect(outcome).toEqual({
    ok: false,
    error: { code: "secret_in_payload", message: `refused to persist a secret in ${field}`, details: { field } },
    duplicate: false,
  });
  for (const table of ["receipts", "outbox", "fixture_tasks", "timers", "leases"])
    expect(query(path, `SELECT * FROM ${table}`)).toEqual([]);
  const audit = query(path, "SELECT decider, refs FROM audit").map((row) => ({
    decider: row["decider"],
    refs: JSON.parse(String(row["refs"])),
  }));
  expect(audit).toEqual([
    { decider: "code:store.persist_filter", refs: { field, name: "test.secret", refused: "secret_in_payload" } },
  ]);
  store.close();
  expect(dumpDatabase(path)).not.toContain(SECRET);
  expect(readFileSync(path, "latin1").includes(SECRET)).toBe(false);
});

test("strings without a match are written normally", async () => {
  const { store } = secretStore();
  const outcome = await store.commit(
    { commandId: store.ports.ids.id("cmd"), name: "test.ok", args: {}, actor: "owner" },
    () => ({ result: "fine", ...createTask("task_a") }),
  );
  expect(outcome.ok).toBe(true);
});
