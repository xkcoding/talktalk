// Refusal and store-internal audit paths must never persist a value a persist filter matches: the
// audit names the field, never the value.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { withhold } from "./persist-filter.ts";
import { commitWrites, createTask, effect, enqueue, fakeStore, fixtureRegistry, FX } from "./testing/fixture.ts";
import { dumpDatabase } from "./testing/schema-fixtures.ts";
import { OutboxWorker } from "./worker.ts";

const SECRET = "canary-value-for-audit-paths";

function secretStore(register?: (fixture: ReturnType<typeof fixtureRegistry>) => void) {
  const fixture = fixtureRegistry();
  fixture.registry.registerPersistFilter((value) => value.includes(SECRET));
  register?.(fixture);
  return fakeStore(1, { fixture });
}

function assertNotPersisted(store: { close(): void }, path: string): void {
  store.close();
  expect(dumpDatabase(path).includes(SECRET)).toBe(false);
  expect(readFileSync(path, "latin1").includes(SECRET)).toBe(false);
}

test.each([
  ["the command name", { name: `task.${SECRET}`, actor: "owner" }],
  ["the actor", { name: "task.cancel", actor: `code:${SECRET}` }],
])("a secret in %s is refused and the refusal audit does not persist it", async (_where, fields) => {
  const { store, path } = secretStore();
  const outcome = await store.commit({ commandId: store.ports.ids.id("cmd"), args: {}, ...fields }, () => ({
    result: null,
  }));
  expect(outcome.ok ? undefined : outcome.error.code).toBe("secret_in_payload");
  assertNotPersisted(store, path);
});

test("a reused command id whose new actor holds a secret: the conflict audit does not persist it", async () => {
  const { store, path } = secretStore();
  const commandId = store.ports.ids.id("cmd");
  await store.commit({ commandId, name: "task.a", args: { n: 1 }, actor: "owner" }, () => ({ result: null }));
  const reused = await store.commit({ commandId, name: "task.a", args: { n: 2 }, actor: `code:${SECRET}` }, () => ({
    result: null,
  }));
  expect(reused.ok ? undefined : reused.error.code).toBe("command_id_conflict");
  assertNotPersisted(store, path);
});

test("INV-OUTBOX-004: a send-gate mismatch whose detail holds a secret supersedes the row without persisting it", async () => {
  const { store, path, log } = secretStore((fixture) =>
    fixture.registry.registerPrecondition("fixture.token", () => ({ ok: false, detail: `token was ${SECRET}` })),
  );
  await commitWrites(store, createTask("task_a"));
  const id = await enqueue(
    store,
    effect(FX.once, "turn", { preconditions: [{ kind: "fixture.token", ref: "task_a", expected: 1 }] }),
  );
  const worker = new OutboxWorker(store, { id: "w1" });
  await worker.drain();
  await worker.idle();
  expect(store.outbox.row(id)?.status).toBe("superseded");
  expect(log).toEqual([]);
  assertNotPersisted(store, path);
});

test("a filtered object key is withheld in the value and in every recorded path below it", () => {
  const withheld: string[] = [];
  const filters = [(value: string) => value.includes(SECRET)];
  const safe = withhold(filters, { [SECRET]: { nested: SECRET }, plain: "ok" }, "refs", withheld);
  expect(JSON.stringify({ safe, withheld }).includes(SECRET)).toBe(false);
  expect(withheld).toEqual(["refs.<key>", "refs.[withheld].nested"]);
});
