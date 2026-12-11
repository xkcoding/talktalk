// A transition observer that fails on a recovery hook's writes cannot stop start-up: like any refused
// module hook, the row takes its class rule without the hook, audited, with an unattended marker.
import { expect, test } from "bun:test";

import { runRecovery } from "./recovery.ts";
import { Store } from "./store.ts";
import { commitWrites, createTask, effect, enqueue, fakeStore, fixtureRegistry } from "./testing/fixture.ts";

test("INV-STORE-012: an observer failing on a recovery hook's transition leaves the row unknown and recovery completes", async () => {
  const fixture = fixtureRegistry();
  fixture.registry.registerEffect({
    type: "fx.hooked",
    class: "once",
    deadlineMs: 1_000,
    onUnknown: (ctx) => ({
      changes: [
        {
          op: "update",
          entity: "task",
          id: "task_a",
          expectedVersion: ctx.get("task", "task_a")?.version ?? 0,
          state: "running",
          decider: "rule:test.unknown",
        },
      ],
    }),
  });
  fixture.registry.registerTransitionObserver("strict", (_ctx, t) => {
    if (t.to === "running") throw new Error("observer bug");
    return undefined;
  });
  const { store, path, ports } = fakeStore(1, { fixture });
  await commitWrites(store, createTask("task_a"));
  const id = await enqueue(store, effect("fx.hooked", "turn-1"));
  await store.outbox.markInFlight(id, (await store.outbox.claim(id, "dead", 60_000)) ?? 0, "dead");
  store.close();

  const restarted = Store.open({ path, registry: fixture.registry, ports });
  await runRecovery(restarted);
  expect(restarted.outbox.row(id)?.status).toBe("unknown");
  expect(restarted.unattended()).toEqual([{ id, type: "fx.hooked", subject: null, code: "observer_failed" }]);
  const trail = restarted.auditTrail("outbox", id).map((row) => [row.decider, row.to, row.refs["refused"] ?? null]);
  expect(trail.slice(-2)).toEqual([
    ["code:store.recovery.hook_refused", null, "observer_failed"],
    ["code:store.outbox.once_unknown", "unknown", null],
  ]);
  expect(restarted.snapshot(["tasks"]).rows[0]).toMatchObject({ state: "queued", version: 1 });
});
