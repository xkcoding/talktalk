// One test per crash point of overview §8.1, each on a real file with a real process crash: a child
// `bun` process drives the store to the point and SIGKILLs itself; this process restarts the store.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { fakePorts } from "../kernel/fakes.ts";
import { resultHandler } from "./outbox-rules.ts";
import { runRecovery } from "./recovery.ts";
import type { ProbeOutcome } from "./registry.ts";
import { Store } from "./store.ts";
import { matrixCommand, type CrashPlan, type MatrixPoint } from "./testing/crash-child.ts";
import { planFor, spawnCrash } from "./testing/faults.ts";
import { fixtureRegistry, query } from "./testing/fixture.ts";
import type { OutboxStatus } from "./types.ts";
import { OutboxWorker } from "./worker.ts";

async function crashAt(point: MatrixPoint, probe: ProbeOutcome = { kind: "confirmed", ref: "probe:ok" }) {
  const plan = planFor(point);
  const { signal, stderr } = await spawnCrash(plan);
  expect({ signal, stderr }).toEqual({ signal: "SIGKILL", stderr: "" });
  const fixture = fixtureRegistry();
  fixture.controls.probe = () => probe;
  const ports = fakePorts(99);
  const store = Store.open({ path: plan.path, registry: fixture.registry, ports });
  await runRecovery(store);
  const afterRecovery = store.outbox.row(plan.effectId);
  const worker = new OutboxWorker(store, { id: "parent" });
  const drain = async () => {
    worker.wake();
    await worker.idle();
  };
  return { plan, store, fixture, afterRecovery, drain, childRuns: childExecutions(plan) };
}

function childExecutions(plan: CrashPlan): number {
  return existsSync(plan.effectsLog) ? readFileSync(plan.effectsLog, "utf8").trim().split("\n").length : 0;
}

describe("crash matrix (overview §8.1)", () => {
  test("INV-STORE-001: crash before COMMIT: the client resends the same commandId and it is processed exactly once", async () => {
    const { plan, store } = await crashAt("before_commit");
    const { command, handler } = matrixCommand(plan);
    expect(query(plan.path, "SELECT version FROM fixture_tasks WHERE id = 'task_a'")).toEqual([{ version: 1 }]);
    expect(await store.commit(command, handler)).toMatchObject({ ok: true, value: { ok: true }, duplicate: false });
    expect(await store.commit(command, handler)).toMatchObject({ ok: true, value: { ok: true }, duplicate: true });
    expect(query(plan.path, "SELECT version, state FROM fixture_tasks WHERE id = 'task_a'")).toEqual([
      { version: 2, state: "running" },
    ]);
  });

  test("crash after COMMIT, before publish: a fresh snapshot after restart contains the committed rows", async () => {
    const { plan, store } = await crashAt("after_commit");
    expect(store.snapshot(["tasks"]).rows.find((row) => row.id === "task_a")).toMatchObject({
      version: 2,
      state: "running",
    });
    const { command, handler } = matrixCommand(plan);
    expect(await store.commit(command, handler)).toMatchObject({ ok: true, duplicate: true });
  });

  test("crash with a pending row: after restart a worker claims it with a new epoch and executes it once", async () => {
    const { plan, store, fixture, afterRecovery, drain } = await crashAt("pending");
    expect(afterRecovery).toMatchObject({ status: "pending", claimEpoch: 0 });
    await drain();
    expect(fixture.log.map((execution) => [execution.id, execution.epoch])).toEqual([[plan.effectId, 1]]);
    expect(store.outbox.row(plan.effectId)?.status).toBe("done");
  });

  test("INV-OUTBOX-003: crash with a claimed row: pending again with its epoch raised; a result under the old epoch is rejected", async () => {
    const { plan, store, afterRecovery, fixture, drain } = await crashAt("claimed");
    expect(afterRecovery).toMatchObject({ status: "pending", claimEpoch: 2 });
    const args = { outboxId: plan.effectId, claimEpoch: 1, result: { kind: "completed" as const } };
    const late = await store.commitInternal(
      { commandId: store.ports.ids.id("cmd"), name: "effect.completed", args, actor: "code:test" },
      resultHandler(store.registry, args),
    );
    expect(late.ok ? undefined : late.error.code).toBe("stale_claim_epoch");
    await drain();
    expect(fixture.log).toHaveLength(1);
  });

  test("crash with an idempotent row in flight: after restart it is re-run with the same dedupe key", async () => {
    const { plan, store, afterRecovery, fixture, drain } = await crashAt("in_flight_idempotent");
    expect(afterRecovery).toMatchObject({ status: "pending", reason: "crash" });
    await drain();
    expect(fixture.log.map((execution) => execution.dedupeKey)).toEqual(["matrix"]);
    expect(store.outbox.row(plan.effectId)?.status).toBe("done");
  });

  test.each<[string, ProbeOutcome, OutboxStatus]>([
    ["confirmed", { kind: "confirmed", ref: "remote=abc" }, "done"],
    ["not confirmed", { kind: "not_confirmed" }, "unknown"],
  ])(
    "INV-OUTBOX-006: crash with a probeable row in flight: the probe runs (%s -> %s) and the effect is not re-executed",
    async (_name, probe, status) => {
      const { plan, store, afterRecovery, fixture, drain } = await crashAt("in_flight_probeable", probe);
      expect(afterRecovery).toMatchObject({ status: "in_flight", phase: "probe" });
      await drain();
      expect(store.outbox.row(plan.effectId)?.status).toBe(status);
      expect(fixture.log).toEqual([]);
    },
  );

  test("INV-OUTBOX-002: crash with a once row in flight: unknown, the module's unknown hook ran in recovery, no re-execution", async () => {
    const { plan, store, afterRecovery, fixture, drain } = await crashAt("in_flight_once");
    expect(afterRecovery).toMatchObject({ status: "unknown", reason: "crash" });
    expect(
      query(plan.path, "SELECT actor, command_id FROM audit WHERE entity_id = ?", `unknown:${plan.effectId}`),
    ).toEqual([{ actor: "code:store.recovery", command_id: null }]);
    await drain();
    expect(fixture.log).toEqual([]);
    expect(store.outbox.row(plan.effectId)?.status).toBe("unknown");
  });

  test("INV-OUTBOX-002: the external effect happened but its result never committed: handled as an in-flight once row", async () => {
    const { afterRecovery, fixture, drain, childRuns } = await crashAt("effect_done_no_result");
    expect(childRuns).toBe(1);
    expect(afterRecovery).toMatchObject({ status: "unknown", reason: "crash" });
    await drain();
    expect(fixture.log).toEqual([]);
  });
});
