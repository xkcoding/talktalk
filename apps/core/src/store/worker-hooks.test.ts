// Module hooks (onResult, onUnknown) whose writes are refused, or which throw, must never stall a
// row: a refused onResult sends the row to `unknown` with its onUnknown hook; a refused onUnknown
// still makes the row `unknown`; a deadline still raises the epoch; recovery still completes.
import { describe, expect, test } from "bun:test";

import type { EffectId } from "@talktalk/protocol";

import { drive } from "../kernel/fakes.ts";
import { runRecovery } from "./recovery.ts";
import type { OutboxHook, ResultHook } from "./registry.ts";
import { Store } from "./store.ts";
import {
  commitWrites,
  count,
  createTask,
  DEADLINE_MS,
  effect,
  enqueue,
  fakeStore,
  fixtureRegistry,
  FX,
} from "./testing/fixture.ts";
import { OutboxWorker } from "./worker.ts";

const KEY = "attempt:A";
const missingTask = {
  changes: [
    {
      op: "update" as const,
      entity: "task" as const,
      id: "task_missing",
      expectedVersion: 1,
      fields: { x: 1 },
      decider: "rule:test.hook",
    },
  ],
};
const invalidTransition = {
  changes: [
    {
      op: "update" as const,
      entity: "task" as const,
      id: "task_a",
      expectedVersion: 1,
      state: "done",
      decider: "rule:test.hook",
    },
  ],
};
const raiseItem: OutboxHook = (_ctx, row) => ({
  audit: [{ entity: "attention", id: `unknown:${row.id}`, to: "open", decider: "rule:test.raise" }],
});

function hooked(type: string, cls: "once" | "probeable", hooks: { onResult?: ResultHook; onUnknown?: OutboxHook }) {
  const fixture = fixtureRegistry();
  fixture.registry.registerEffect({
    type,
    class: cls,
    deadlineMs: DEADLINE_MS,
    ...(cls === "probeable" ? { probe: { run: async () => ({ kind: "not_confirmed" as const }), maxErrors: 3 } } : {}),
    ...hooks,
  });
  return fixture;
}

async function started(fixture: ReturnType<typeof fixtureRegistry>) {
  const opened = fakeStore(1, { fixture });
  await commitWrites(opened.store, createTask("task_a"));
  const worker = new OutboxWorker(opened.store, { id: "w1" });
  worker.start();
  return { ...opened, worker };
}

describe("refused module hook writes in the worker", () => {
  test("INV-OUTBOX-005: an onResult write refused by validation sends the row to unknown with onUnknown, and the key moves on", async () => {
    const fixture = hooked("fx.hooked", "once", { onResult: () => missingTask, onUnknown: raiseItem });
    fixture.registry.registerExecutor("fx.hooked", async () => ({ kind: "completed" }));
    const { store, worker, ports, path } = await started(fixture);
    const first = await enqueue(store, effect("fx.hooked", "first", { serialKey: KEY }));
    const second = await enqueue(store, effect(FX.once, "second", { serialKey: KEY }));
    await drive(ports.time, worker.idle());
    expect(store.outbox.row(first)).toMatchObject({ status: "unknown", reason: "result_hook_refused" });
    expect(count(path, "audit", "decider = 'rule:test.raise' AND entity_id = ?", `unknown:${first}`)).toBe(1);
    expect(store.outbox.row(second)?.status).toBe("done");
  });

  test("INV-OUTBOX-006: a deadline whose onUnknown write is refused still raises the epoch; the late result stays evidence", async () => {
    const fixture = hooked("fx.hooked", "once", { onUnknown: () => invalidTransition });
    const finish = Promise.withResolvers<void>();
    const executing = Promise.withResolvers<void>();
    fixture.registry.registerExecutor("fx.hooked", async () => {
      executing.resolve();
      await finish.promise;
      return { kind: "completed" };
    });
    const { store, worker, ports } = await started(fixture);
    const id = await enqueue(store, effect("fx.hooked", "slow"));
    await executing.promise;
    ports.time.advance(DEADLINE_MS);
    await drive(ports.time, worker.idle());
    finish.resolve();
    await drive(ports.time, worker.idle());
    expect(store.outbox.row(id)).toMatchObject({ status: "unknown", claimEpoch: 2 });
    expect(store.outbox.row(id)?.evidence).toHaveLength(1);
  });

  test("INV-OUTBOX-002: a probe whose onUnknown write is refused ends unknown instead of spinning", async () => {
    const fixture = hooked("fx.probed", "probeable", { onUnknown: () => invalidTransition });
    fixture.registry.registerExecutor("fx.probed", async () => ({ kind: "ambiguous" }));
    const { store, worker, ports } = await started(fixture);
    const id = await enqueue(store, effect("fx.probed", "push"));
    await drive(ports.time, worker.idle(), 200);
    expect(store.outbox.row(id)?.status).toBe("unknown");
  });
});

test("INV-OUTBOX-002: an onUnknown hook that throws during recovery cannot fail recovery; the row still becomes unknown", async () => {
  const fixture = hooked("fx.hooked", "once", {
    onUnknown: () => {
      throw new Error("module bug");
    },
  });
  const { store, path, ports } = fakeStore(1, { fixture });
  const id: EffectId = await enqueue(store, effect("fx.hooked", "turn"));
  await store.outbox.markInFlight(id, (await store.outbox.claim(id, "dead", 60_000)) ?? 0, "dead");
  store.close();
  const restarted = Store.open({ path, registry: fixture.registry, ports });
  await runRecovery(restarted);
  expect(restarted.health).toBe("ok");
  expect(restarted.outbox.row(id)?.status).toBe("unknown");
});
