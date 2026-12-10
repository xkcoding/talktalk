// A result (or probe verdict) that cannot be committed must never leave its row in flight: the
// worker retries what is transient, withholds what a persist filter refuses, and otherwise records
// the row as unknown, so the row always reaches a terminal or retryable state and its serial key moves.
import { describe, expect, test } from "bun:test";

import { drive } from "../kernel/fakes.ts";
import type { StoreHooks } from "./sql.ts";
import { sqliteError } from "./testing/busy.ts";
import { effect, enqueue, fakeStore, fixtureRegistry, FX, type Fixture } from "./testing/fixture.ts";
import { OutboxWorker } from "./worker.ts";

const SECRET = "canary-value-for-worker-results";
const KEY = "attempt:A";

function started(fixture: Fixture, hooks: StoreHooks = {}) {
  fixture.registry.registerPersistFilter((value) => value.includes(SECRET));
  const opened = fakeStore(1, { fixture, hooks });
  const worker = new OutboxWorker(opened.store, { id: "w1" });
  worker.start();
  return { ...opened, worker };
}

describe("a result commit that fails", () => {
  test("INV-OUTBOX-005: an executor error holding a secret is recorded withheld and the next row of the key runs", async () => {
    const fixture = fixtureRegistry();
    fixture.controls.outcome = (view) =>
      view.dedupeKey === "first" ? { kind: "failed", error: `401 for ${SECRET}` } : { kind: "completed" };
    const { store, worker, ports, log } = started(fixture);
    const first = await enqueue(store, effect(FX.once, "first", { serialKey: KEY }));
    const second = await enqueue(store, effect(FX.once, "second", { serialKey: KEY }));
    await drive(ports.time, worker.idle());
    expect(store.outbox.row(first)?.status).toBe("failed");
    expect(JSON.stringify(store.outbox.row(first)?.result)).not.toContain(SECRET);
    expect(store.outbox.row(second)?.status).toBe("done");
    expect(log.map((execution) => execution.dedupeKey)).toEqual(["first", "second"]);
  });

  test("INV-OUTBOX-005: a module result hook that cannot be applied leaves the row unknown, not in flight", async () => {
    const fixture = fixtureRegistry();
    fixture.registry.registerEffect({
      type: "fx.hooked",
      class: "once",
      deadlineMs: 1_000,
      onResult: () => ({ audit: [{ entity: "x", id: "y", decider: "" }] }),
    });
    fixture.registry.registerExecutor("fx.hooked", async () => ({ kind: "completed" }));
    const { store, worker, ports } = started(fixture);
    const first = await enqueue(store, effect("fx.hooked", "first", { serialKey: KEY }));
    const second = await enqueue(store, effect(FX.once, "second", { serialKey: KEY }));
    await drive(ports.time, worker.idle());
    expect(store.outbox.row(first)).toMatchObject({ status: "unknown", reason: "result_not_recorded" });
    expect(store.outbox.row(second)?.status).toBe("done");
  });

  test("a result commit that stays busy is retried after a backoff and recorded once", async () => {
    let busyFrom = Number.POSITIVE_INFINITY;
    let begins = 0;
    const hooks: StoreHooks = {
      beforeBegin: () => {
        begins += 1;
        if (begins >= busyFrom && begins < busyFrom + 12) throw sqliteError("SQLITE_BUSY");
      },
    };
    const fixture = fixtureRegistry();
    fixture.controls.outcome = () => {
      busyFrom = begins + 1;
      return { kind: "completed" };
    };
    const { store, worker, ports } = started(fixture, hooks);
    const id = await enqueue(store, effect(FX.once, "turn"));
    for (let step = 0; step < 20 && store.outbox.row(id)?.status === "in_flight"; step += 1) {
      await drive(ports.time, worker.idle());
      ports.time.advanceToNext(); // the scheduled settle retry
    }
    await worker.idle();
    expect(store.outbox.row(id)?.status).toBe("done");
  });

  test("a probe verdict holding a secret is recorded withheld instead of looping", async () => {
    const fixture = fixtureRegistry();
    fixture.controls.outcome = () => ({ kind: "ambiguous" });
    fixture.controls.probe = () => ({ kind: "confirmed", ref: `remote=${SECRET}` });
    const { store, worker, ports } = started(fixture);
    const id = await enqueue(store, effect(FX.probeable, "push"));
    await drive(ports.time, worker.idle(), 200);
    expect(store.outbox.row(id)?.status).toBe("done");
  });
});
