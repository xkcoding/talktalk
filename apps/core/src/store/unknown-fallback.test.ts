// "Uncertain outcome goes to the owner": a row that becomes unknown without its module's onUnknown
// hook having run (no hook, a hook that throws or whose writes are refused, the worker's
// effect.unrecordable, recovery's fallback) still reaches the owner: every registered unknown
// fallback observer gets its effect id, type, subject and the refusal code (never payload values),
// and the outbox row change is published on the `outbox` topic of the change stream.
import { describe, expect, test } from "bun:test";

import type { EffectId } from "@talktalk/protocol";

import { drive } from "../kernel/fakes.ts";
import { unrecordableHandler } from "./outbox-rules.ts";
import { runRecovery } from "./recovery.ts";
import type { UnattendedUnknown } from "./registry.ts";
import { Store } from "./store.ts";
import {
  commitWrites,
  createTask,
  DEADLINE_MS,
  effect,
  enqueue,
  fakeStore,
  fixtureRegistry,
} from "./testing/fixture.ts";
import type { ChangeEvent, Writes } from "./types.ts";
import { OutboxWorker } from "./worker.ts";

const refusedWrite: Writes = {
  changes: [
    { op: "update", entity: "task", id: "task_missing", expectedVersion: 1, fields: {}, decider: "rule:test.hook" },
  ],
};

function observed(onUnknown?: () => Writes) {
  const fixture = fixtureRegistry();
  fixture.registry.registerEffect({
    type: "fx.watched",
    class: "once",
    deadlineMs: DEADLINE_MS,
    ...(onUnknown === undefined ? {} : { onUnknown }),
  });
  fixture.registry.registerExecutor("fx.watched", async () => ({ kind: "ambiguous" }));
  const fallbacks: UnattendedUnknown[] = [];
  fixture.registry.registerUnknownFallback((unknown) => fallbacks.push(unknown));
  return { fixture, fallbacks };
}

function watch(store: Store): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  store.subscribe(["outbox"], (event) => events.push(event));
  return events;
}

const unknownEvents = (events: readonly ChangeEvent[], id: EffectId) =>
  events.filter((event) => event.kind === "outbox" && event.outbox.id === id && event.outbox.status === "unknown");

describe("a hookless unknown reaches the owner", () => {
  test.each([
    ["the onUnknown write is refused", () => refusedWrite, "not_found"],
    [
      "onUnknown throws",
      () => {
        throw new Error("module bug");
      },
      "hook_threw",
    ],
    ["no onUnknown is registered", undefined, "no_hook"],
  ] as const)(
    "INV-OUTBOX-002: when %s, the fallback observer and the change stream see it",
    async (_name, hook, code) => {
      const { fixture, fallbacks } = observed(hook);
      const { store, ports } = fakeStore(1, { fixture });
      await commitWrites(store, createTask("task_a"));
      const events = watch(store);
      const worker = new OutboxWorker(store, { id: "w1" });
      worker.start();
      const id = await enqueue(store, { ...effect("fx.watched", "turn"), subject: "task_a" });
      await drive(ports.time, worker.idle());
      expect(store.outbox.row(id)?.status).toBe("unknown");
      expect(fallbacks).toEqual([{ id, type: "fx.watched", subject: "task_a", code }]);
      expect(unknownEvents(events, id)).toHaveLength(1);
    },
  );

  test("an onUnknown hook that runs is the module's own item: no fallback call", async () => {
    const { fixture, fallbacks } = observed(() => ({
      audit: [{ entity: "attention", id: "x", decider: "rule:test.raise" }],
    }));
    const { store, ports } = fakeStore(1, { fixture });
    const worker = new OutboxWorker(store, { id: "w1" });
    worker.start();
    await enqueue(store, effect("fx.watched", "turn"));
    await drive(ports.time, worker.idle());
    expect(fallbacks).toEqual([]);
  });

  test("the worker's effect.unrecordable reaches the observer with its code", async () => {
    const { fixture, fallbacks } = observed(() => ({ audit: [] }));
    const { store } = fakeStore(1, { fixture });
    const events = watch(store);
    const id = await enqueue(store, effect("fx.watched", "turn"));
    await store.outbox.markInFlight(id, (await store.outbox.claim(id, "w", 60_000)) ?? 0, "w");
    await store.commitInternal(
      { commandId: store.ports.ids.id("cmd"), name: "effect.unrecordable", args: { outboxId: id }, actor: "code:test" },
      unrecordableHandler(id, 1, "handler_failed"),
    );
    expect(fallbacks).toEqual([{ id, type: "fx.watched", subject: null, code: "handler_failed" }]);
    expect(unknownEvents(events, id)).toHaveLength(1);
  });

  test("recovery's hookless fallback reaches the observer and the stream", async () => {
    const { fixture, fallbacks } = observed(() => refusedWrite);
    const { store, path, ports } = fakeStore(1, { fixture });
    const id = await enqueue(store, effect("fx.watched", "turn"));
    await store.outbox.markInFlight(id, (await store.outbox.claim(id, "dead", 60_000)) ?? 0, "dead");
    store.close();
    const restarted = Store.open({ path, registry: fixture.registry, ports });
    const events = watch(restarted);
    await runRecovery(restarted);
    expect(fallbacks).toEqual([{ id, type: "fx.watched", subject: null, code: "not_found" }]);
    expect(unknownEvents(events, id)).toHaveLength(1);
  });
});
