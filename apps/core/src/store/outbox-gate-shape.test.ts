// INV-OUTBOX-004 must fail closed on malformed preconditions: refused at write time, and a stored
// list that does not decode supersedes the row instead of being silently shortened.
import { expect, test } from "bun:test";

import { commitWrites, createTask, effect, enqueue, exec, fakeStore, FX } from "./testing/fixture.ts";
import type { Precondition } from "./types.ts";
import { OutboxWorker } from "./worker.ts";

const valid = { kind: "fixture.generation", ref: "task_a", expected: 1 };

test("INV-OUTBOX-004: an effect with a malformed precondition is refused at write time", async () => {
  const { store } = fakeStore();
  // A JS caller can pass anything; the static type does not protect the store.
  const malformed: Precondition[] = JSON.parse(JSON.stringify([valid, { kind: 5, ref: "task_a" }]));
  const outcome = await commitWrites(store, { effects: [effect(FX.once, "turn", { preconditions: malformed })] });
  expect(outcome.ok).toBe(false);
  expect(store.outbox.rows()).toEqual([]);
});

test("INV-OUTBOX-004: a stored precondition list that does not decode fails closed and nothing is sent", async () => {
  const { store, path, log } = fakeStore();
  await commitWrites(store, createTask("task_a"));
  const id = await enqueue(store, effect(FX.once, "turn", { preconditions: [valid] }));
  exec(path, "UPDATE outbox SET preconditions = ? WHERE id = ?", JSON.stringify([valid, { bogus: true }]), id);
  const worker = new OutboxWorker(store, { id: "w1" });
  await worker.drain();
  await worker.idle();
  expect(store.outbox.row(id)).toMatchObject({ status: "superseded", reason: "precondition_undecodable" });
  expect(log).toEqual([]);
});
