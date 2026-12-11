import { describe, expect, test } from "bun:test";

import { resultHandler } from "./outbox-rules.ts";
import { runRecovery } from "./recovery.ts";
import { Registry } from "./registry.ts";
import { Store } from "./store.ts";
import { commitWrites, count, createTask, effect, enqueue, fakeStore, FX } from "./testing/fixture.ts";
import { metrics } from "./testing/metrics.ts";

describe("effect registration", () => {
  test.each([
    ["a probeable type without a probe", { type: "a", class: "probeable", deadlineMs: 1 }],
    [
      "a retry policy on a once type",
      { type: "b", class: "once", deadlineMs: 1, retry: { maxAttempts: 2, backoffMs: 1 } },
    ],
    ["a type without a deadline", { type: "c", class: "idempotent", deadlineMs: 0 }],
  ] as const)("refuses %s", (_name, registration) => {
    expect(() => new Registry().registerEffect(registration)).toThrow(TypeError);
  });

  test("INV-OUTBOX-007: an effect type without a declared class is stored, executed and recovered as once", async () => {
    const { store, ports, path, registry } = fakeStore();
    const id = await enqueue(store, effect(FX.unregistered, "dk"));
    expect(store.outbox.row(id)?.class).toBe("once");
    const epoch = await store.outbox.claim(id, "w1", 1_000);
    expect((await store.outbox.markInFlight(id, epoch ?? 0, "w1")).ok).toBe(true);
    store.close();
    const restarted = Store.open({ path, registry, ports });
    await runRecovery(restarted);
    expect(restarted.outbox.row(id)).toMatchObject({ status: "unknown", reason: "crash" });
  });
});

describe("claim with compare-and-set and claim epoch", () => {
  test("INV-OUTBOX-003: two workers racing for one row: exactly one claim wins with epoch E+1", async () => {
    const { store } = fakeStore();
    const id = await enqueue(store, effect(FX.once, "dk"));
    const claims = await Promise.all([store.outbox.claim(id, "A", 1_000), store.outbox.claim(id, "B", 1_000)]);
    expect(claims.filter((epoch) => epoch !== undefined)).toEqual([1]);
    expect(claims.filter((epoch) => epoch === undefined)).toHaveLength(1);
    expect(store.outbox.claimable()).toEqual([]);
  });

  test("INV-OUTBOX-003: an expired claim cannot go in flight and the stale attempt is audited", async () => {
    const { store, ports, path, log } = fakeStore();
    const id = await enqueue(store, effect(FX.once, "dk"));
    expect(await store.outbox.claim(id, "A", 1_000)).toBe(1);
    ports.time.advance(1_001);
    expect(await store.outbox.expireLeases()).toBe(1);
    expect(await store.outbox.claim(id, "B", 1_000)).toBe(2);
    expect(await store.outbox.markInFlight(id, 1, "A")).toEqual({ ok: false, reason: "stale" });
    expect(store.outbox.row(id)).toMatchObject({ status: "claimed", claimEpoch: 2 });
    expect(count(path, "audit", "decider = 'code:store.outbox.in_flight_cas' AND entity_id = ?", id)).toBe(1);
    expect(log).toEqual([]);
  });

  test("INV-OUTBOX-003: a late result from an earlier claim is rejected, audited, and changes nothing", async () => {
    const { store, ports, path } = fakeStore();
    await commitWrites(store, createTask("task_a"));
    const id = await enqueue(store, effect(FX.once, "dk"));
    for (const worker of ["A", "B"]) {
      await store.outbox.claim(id, worker, 1_000);
      ports.time.advance(1_001);
      await store.outbox.expireLeases();
    }
    expect(await store.outbox.claim(id, "C", 1_000)).toBe(3);
    expect((await store.outbox.markInFlight(id, 3, "C")).ok).toBe(true);
    const args = { outboxId: id, claimEpoch: 2, result: { kind: "completed" as const } };
    const late = await store.commitInternal(
      { commandId: ports.ids.id("cmd"), name: "effect.completed", args, actor: "code:test" },
      resultHandler(store.registry, args),
    );
    expect(late.ok ? undefined : late.error.code).toBe("stale_claim_epoch");
    expect(store.outbox.row(id)).toMatchObject({ status: "in_flight", claimEpoch: 3 });
    expect(store.snapshot(["tasks"]).rows).toMatchObject([{ id: "task_a", version: 1, state: "queued" }]);
    expect(count(path, "audit", "decider = 'code:store.outbox.stale_result' AND entity_id = ?", id)).toBe(1);
  });

  test("INV-OUTBOX-003: over 10,000 generated claim, lease-expiry and result sequences: no double claim, no stale result accepted", async () => {
    const report = await metrics.claimFencing();
    expect(report).toMatchObject({ sequences: 10_000, doubleClaims: 0, staleAccepted: 0 });
    expect(report.operations).toBeGreaterThan(30_000);
  }, 60_000);
});
