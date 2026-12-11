import { describe, expect, test } from "bun:test";

import { commitWrites, createTask, effect, enqueue, fakeStore, fixtureRegistry, FX, query } from "./testing/fixture.ts";
import { metrics } from "./testing/metrics.ts";
import type { Writes } from "./types.ts";
import { OutboxWorker } from "./worker.ts";

const generation = (taskId: string, expected: number) => ({ kind: "fixture.generation", ref: taskId, expected });
const bump = (taskId: string, expectedVersion: number, to: number): Writes => ({
  changes: [
    {
      op: "update",
      entity: "task",
      id: taskId,
      expectedVersion,
      fields: { generation: to },
      decider: "rule:test.retry",
    },
  ],
});

async function runAll(store: ReturnType<typeof fakeStore>["store"]): Promise<void> {
  const worker = new OutboxWorker(store, { id: "w1" });
  await worker.drain();
  await worker.idle();
}

describe("send gate re-checks preconditions", () => {
  test("INV-OUTBOX-004: a precondition changed after enqueue supersedes the row and nothing is sent", async () => {
    const { store, path, log } = fakeStore();
    await commitWrites(store, createTask("task_a"));
    const id = await enqueue(store, effect(FX.once, "turn", { preconditions: [generation("task_a", 1)] }));
    await commitWrites(store, bump("task_a", 1, 2));
    await runAll(store);
    expect(store.outbox.row(id)).toMatchObject({ status: "superseded", reason: "precondition_failed" });
    expect(log).toEqual([]);
    const [audit] = query(path, "SELECT decider, refs FROM audit WHERE entity_id = ? AND to_state = 'superseded'", id);
    expect(audit?.["decider"]).toBe("code:store.outbox.send_gate");
    expect(JSON.parse(String(audit?.["refs"]))).toEqual({
      kind: "fixture.generation",
      ref: "task_a",
      detail: "generation is 2",
    });
  });

  test("INV-OUTBOX-004: a precondition of an unregistered kind fails closed", async () => {
    const { store, log } = fakeStore();
    const id = await enqueue(
      store,
      effect(FX.once, "turn", { preconditions: [{ kind: "nobody.registered", ref: "x", expected: 1 }] }),
    );
    await runAll(store);
    expect(store.outbox.row(id)).toMatchObject({ status: "superseded", reason: "precondition_unknown_kind" });
    expect(log).toEqual([]);
  });

  test("a change after in_flight does not retract the send: the result is accepted and the module receives it", async () => {
    const fixture = fixtureRegistry();
    const seen: string[] = [];
    fixture.registry.registerEffect({
      type: "fx.observed",
      class: "once",
      deadlineMs: 1_000,
      onResult: (_ctx, row, result) => (seen.push(`${row.id}:${result.kind}`), {}),
    });
    const executing = Promise.withResolvers<() => void>();
    fixture.registry.registerExecutor(
      "fx.observed",
      () => new Promise((resolve) => executing.resolve(() => resolve({ kind: "completed" }))),
    );
    const { store } = fakeStore(1, { fixture });
    await commitWrites(store, createTask("task_a"));
    const id = await enqueue(store, effect("fx.observed", "turn", { preconditions: [generation("task_a", 1)] }));
    const worker = new OutboxWorker(store, { id: "w1" });
    await worker.drain();
    const release = await executing.promise;
    await commitWrites(store, bump("task_a", 1, 2));
    expect(store.outbox.row(id)?.status).toBe("in_flight");
    release();
    await worker.idle();
    expect(store.outbox.row(id)?.status).toBe("done");
    expect(seen).toEqual([`${id}:completed`]);
  });

  test("INV-OUTBOX-004: in generated sequences every row whose precondition changed is superseded and never sent", async () => {
    const report = await metrics.sendGate();
    expect(report.changed).toBeGreaterThan(0);
    expect(report.changedSuperseded).toBe(report.changed);
    expect(report.changedExecuted).toBe(0);
    expect(report.unchangedExecuted).toBe(report.unchanged);
  }, 60_000);
});
