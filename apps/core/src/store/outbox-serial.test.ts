import { describe, expect, test } from "bun:test";

import type { EffectId } from "@talktalk/protocol";

import { resultHandler } from "./outbox-rules.ts";
import type { Store } from "./store.ts";
import { commitWrites, effect, enqueue, exec, fakeStore, fixtureRegistry, FX } from "./testing/fixture.ts";
import { OutboxWorker } from "./worker.ts";

const A = "attempt:A";

async function inFlight(store: Store, id: EffectId): Promise<number> {
  const epoch = (await store.outbox.claim(id, "w", 60_000)) ?? 0;
  await store.outbox.markInFlight(id, epoch, "w");
  return epoch;
}

async function complete(store: Store, id: EffectId, claimEpoch: number): Promise<void> {
  const args = { outboxId: id, claimEpoch, result: { kind: "completed" as const } };
  await store.commitInternal(
    { commandId: store.ports.ids.id("cmd"), name: "effect.completed", args, actor: "code:test" },
    resultHandler(store.registry, args),
  );
}

const claimable = (store: Store) => store.outbox.claimable().map((row) => row.id);

describe("serial keys (INV-OUTBOX-005)", () => {
  test("INV-OUTBOX-005: a second row waits until the first row of its key is terminal", async () => {
    const { store } = fakeStore();
    const r1 = await enqueue(store, effect(FX.once, "r1", { serialKey: A }));
    const r2 = await enqueue(store, effect(FX.once, "r2", { serialKey: A }));
    expect(claimable(store)).toEqual([r1]);
    const epoch = await inFlight(store, r1);
    expect(claimable(store)).toEqual([]);
    expect(await store.outbox.claim(r2, "w", 1_000)).toBeUndefined();
    await complete(store, r1, epoch);
    expect(claimable(store)).toEqual([r2]);
  });

  test("INV-OUTBOX-005: rows with different keys run independently", async () => {
    const { store } = fakeStore();
    const r1 = await enqueue(store, effect(FX.once, "r1", { serialKey: A }));
    const r3 = await enqueue(store, effect(FX.once, "r3", { serialKey: "attempt:B" }));
    await inFlight(store, r1);
    expect(claimable(store)).toEqual([r3]);
  });

  test("INV-OUTBOX-005: a worker draining one key never has two rows of it active and runs them in creation order", async () => {
    const fixture = fixtureRegistry();
    const { store, log } = fakeStore(1, { fixture });
    let overlap = 0;
    fixture.controls.outcome = (view) => {
      const active = store.outbox
        .rows()
        .filter((row) => row.serialKey === A && row.status === "in_flight" && row.id !== view.id);
      overlap += active.length;
      return { kind: "completed" };
    };
    const ids: EffectId[] = [];
    for (let i = 0; i < 6; i += 1) ids.push(await enqueue(store, effect(FX.once, `r${i}`, { serialKey: A })));
    const worker = new OutboxWorker(store, { id: "w1" });
    worker.start();
    await worker.idle();
    expect(log.map((execution) => execution.id)).toEqual(ids);
    expect(overlap).toBe(0);
  });
});

describe("supersede by serial key in the same transaction", () => {
  test("cancel supersedes queued sends, leaves the in-flight one, and queues the interrupt last", async () => {
    const { store, path } = fakeStore();
    const r1 = await enqueue(store, effect(FX.once, "turn", { serialKey: A }));
    const r1Epoch = await inFlight(store, r1);
    const r2 = await enqueue(store, effect(FX.once, "answer", { serialKey: A }));
    const r3 = await enqueue(store, effect(FX.once, "answer2", { serialKey: A }));
    // The spec state "R2 claimed while R1 is in flight" cannot arise through claim() (serial keys); set it directly.
    exec(path, "UPDATE outbox SET status = 'claimed', claim_epoch = 1 WHERE id = ?", r2);
    const r4 = store.ports.ids.id("effect");
    await commitWrites(store, {
      supersede: [{ serialKey: A, reason: "cancelled", decider: "rule:dispatch.cancel" }],
      effects: [{ ...effect(FX.idempotent, "interrupt", { serialKey: A }), id: r4 }],
    });
    expect([r1, r2, r3, r4].map((id) => [store.outbox.row(id)?.status, store.outbox.row(id)?.reason])).toEqual([
      ["in_flight", null],
      ["superseded", "cancelled"],
      ["superseded", "cancelled"],
      ["pending", null],
    ]);
    expect(claimable(store)).toEqual([]);
    await complete(store, r1, r1Epoch);
    expect(claimable(store)).toEqual([r4]);
  });

  test("a claimed row superseded before it went in flight is not executed", async () => {
    const { store, log } = fakeStore();
    const r2 = await enqueue(store, effect(FX.once, "answer", { serialKey: A }));
    const epoch = (await store.outbox.claim(r2, "W", 60_000)) ?? 0;
    await commitWrites(store, { supersede: [{ serialKey: A, reason: "cancelled", decider: "rule:dispatch.cancel" }] });
    expect(await store.outbox.markInFlight(r2, epoch, "W")).toEqual({ ok: false, reason: "stale" });
    expect(store.outbox.row(r2)?.status).toBe("superseded");
    expect(log).toEqual([]);
  });
});
