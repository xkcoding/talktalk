import { describe, expect, test } from "bun:test";

import { drive } from "../kernel/fakes.ts";
import type { ExecutorResult, ProbeOutcome } from "./registry.ts";
import { DEADLINE_MS, effect, enqueue, fakeStore, fixtureRegistry, FX, query } from "./testing/fixture.ts";
import type { OutboxStatus } from "./types.ts";
import { OutboxWorker } from "./worker.ts";

function storeWith(outcomes: { execute?: ExecutorResult[]; probe?: ProbeOutcome[] }) {
  const fixture = fixtureRegistry();
  const execute = [...(outcomes.execute ?? [])];
  const probe = [...(outcomes.probe ?? [])];
  fixture.controls.outcome = () => execute.shift() ?? { kind: "completed" };
  fixture.controls.probe = () => probe.shift() ?? { kind: "confirmed", ref: "probe:ok" };
  const opened = fakeStore(1, { fixture });
  const worker = new OutboxWorker(opened.store, { id: "w1" });
  worker.start();
  return { ...opened, worker };
}

describe("result kinds and ambiguous outcomes (INV-OUTBOX-006)", () => {
  test.each<[string, ProbeOutcome, OutboxStatus]>([
    ["confirmed", { kind: "confirmed", ref: "origin/main=abc123" }, "done"],
    ["not confirmed", { kind: "not_confirmed" }, "unknown"],
  ])("INV-OUTBOX-006: an ambiguous probeable push is probed: %s -> %s", async (_name, verdict, status) => {
    const { store, worker, log } = storeWith({
      execute: [{ kind: "ambiguous", detail: "network timeout" }],
      probe: [verdict],
    });
    const id = await enqueue(store, effect(FX.probeable, "push"));
    await worker.idle();
    expect(store.outbox.row(id)?.status).toBe(status);
    expect(log).toHaveLength(1);
  });

  test("INV-OUTBOX-006: an ambiguous once send becomes unknown, its module hook runs in that transaction, and it is never claimable again", async () => {
    const { store, worker, path, log } = storeWith({ execute: [{ kind: "ambiguous" }] });
    const id = await enqueue(store, effect(FX.once, "turn"));
    await worker.idle();
    expect(store.outbox.row(id)).toMatchObject({ status: "unknown", reason: "ambiguous", claimEpoch: 2 });
    const rows = query(
      path,
      "SELECT command_id, decider FROM audit WHERE entity_id IN (?, ?) ORDER BY seq",
      id,
      `unknown:${id}`,
    );
    expect(rows.map((row) => row["decider"])).toEqual(["rule:fixture.unknown", "code:store.outbox.once_unknown"]);
    expect(new Set(rows.map((row) => row["command_id"])).size).toBe(1);
    worker.wake();
    await worker.idle();
    expect(store.outbox.claimable()).toEqual([]);
    expect(log).toHaveLength(1);
  });
});

describe("executor deadlines", () => {
  test("INV-OUTBOX-006: a late completion after the deadline is kept as evidence and changes nothing", async () => {
    const fixture = fixtureRegistry();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    fixture.controls.outcome = async () => {
      started.resolve();
      await finish.promise;
      return { kind: "completed", value: "late" };
    };
    const { store, ports, path } = fakeStore(1, { fixture });
    const worker = new OutboxWorker(store, { id: "w1" });
    worker.start();
    const id = await enqueue(store, effect(FX.once, "turn"));
    await started.promise;
    ports.time.advance(DEADLINE_MS - 1);
    expect(store.outbox.row(id)?.status).toBe("in_flight");
    ports.time.advance(1);
    await drive(ports.time, (async () => store.outbox.row(id)?.status)());
    expect(store.outbox.row(id)?.status).toBe("unknown");
    finish.resolve();
    await drive(ports.time, Promise.resolve()); // one macrotask turn: the late result reaches the worker
    await worker.idle();
    const row = store.outbox.row(id);
    expect(row).toMatchObject({ status: "unknown", reason: "deadline", claimEpoch: 2 });
    expect(row?.evidence).toMatchObject([{ late: { kind: "completed", value: "late" }, epoch: 1 }]);
    expect(
      query(path, "SELECT decider FROM audit WHERE entity_id = ? ORDER BY seq", id).map((r) => r["decider"]),
    ).toEqual(["code:store.outbox.once_unknown", "code:store.outbox.stale_result"]);
  });
});

describe("bounded retry for idempotent effects only", () => {
  test("an idempotent effect with at most 3 attempts runs exactly 3 times and ends failed", async () => {
    const failing: ExecutorResult = { kind: "failed", error: "503" };
    const { store, worker, ports, log } = storeWith({ execute: [failing, failing, failing, failing] });
    const id = await enqueue(store, effect(FX.idempotent, "notify"));
    for (const backoff of [0, 100, 200, 400]) {
      ports.time.advance(backoff);
      await worker.idle();
    }
    expect(log.map((execution) => execution.dedupeKey)).toEqual(["notify", "notify", "notify"]);
    expect(store.outbox.row(id)).toMatchObject({ status: "failed", attempts: 3 });
  });

  test.each([FX.once, FX.probeable])("a failed %s effect is never retried", async (type) => {
    const { store, worker, ports, log } = storeWith({ execute: [{ kind: "failed" }] });
    const id = await enqueue(store, effect(type, "x"));
    await worker.idle();
    ports.time.advance(60_000);
    await worker.idle();
    expect(store.outbox.row(id)?.status).toBe("failed");
    expect(log).toHaveLength(1);
  });

  test("INV-OUTBOX-006: probe errors exhaust into unknown and the effect itself is never re-executed", async () => {
    const error: ProbeOutcome = { kind: "probe_error", detail: "gh: rate limited" };
    const { store, worker, ports, log } = storeWith({ execute: [{ kind: "ambiguous" }], probe: [error, error, error] });
    const id = await enqueue(store, effect(FX.probeable, "pr"));
    for (const backoff of [0, 50, 100]) {
      ports.time.advance(backoff);
      await worker.idle();
    }
    expect(store.outbox.row(id)).toMatchObject({ status: "unknown", reason: "probe_errors_exhausted", probeErrors: 2 });
    expect(log).toHaveLength(1);
  });
});
