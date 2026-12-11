// More crash windows with real process crashes (SIGKILLed child `bun` processes): the external
// effect done but its result not committed for every class (through the real worker), a crash in the
// middle of committing effect.completed, a crash while a row waits for its probe, a crash in the
// middle of recovery after each step, and the writer lock held by another OS process.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { fakePorts } from "../kernel/fakes.ts";
import { isStoreError } from "./errors.ts";
import { RECOVERY_STEPS, runRecovery, type RecoveryStep } from "./recovery.ts";
import { Store } from "./store.ts";
import { CRASH_CHILD, recoveryHookCommand, type CrashPlan, type MatrixPoint } from "./testing/crash-child.ts";
import { planFor, spawnCrash } from "./testing/faults.ts";
import { count, fixtureRegistry, FX, query, tempDb } from "./testing/fixture.ts";
import { OutboxWorker } from "./worker.ts";

const childRuns = (plan: CrashPlan) =>
  existsSync(plan.effectsLog) ? readFileSync(plan.effectsLog, "utf8").trim().split("\n").length : 0;

async function restartAfter(point: MatrixPoint, extra: Partial<CrashPlan> = {}) {
  const plan = planFor(point, extra);
  expect(await spawnCrash(plan)).toEqual({ signal: "SIGKILL", stderr: "" });
  const fixture = fixtureRegistry();
  if (point === "mid_recovery") {
    const { command, handler } = recoveryHookCommand(plan);
    fixture.registry.registerRecoveryHook("lanes", 10, async (ctx) => {
      await ctx.commit(command, handler);
    });
  }
  // The child ran on the real clock; restart later than any real time so its deadlines are past.
  const ports = fakePorts(99, Date.UTC(2030, 0, 1));
  const store = Store.open({ path: plan.path, registry: fixture.registry, ports });
  const atCrash = store.outbox.row(plan.effectId);
  await runRecovery(store);
  ports.time.advance(0); // overdue timers fire
  await store.settled();
  const afterRecovery = store.outbox.row(plan.effectId);
  const worker = new OutboxWorker(store, { id: "parent" });
  worker.start();
  await worker.idle();
  return { plan, store, fixture, atCrash, afterRecovery };
}

describe("external effect done, result not committed (overview §8.1 row 8), through the worker", () => {
  test("INV-OUTBOX-006: an idempotent row is re-run with the same dedupe key", async () => {
    const { plan, store, fixture, afterRecovery } = await restartAfter("effect_done_no_result_idempotent");
    expect(childRuns(plan)).toBe(1);
    expect(afterRecovery).toMatchObject({ status: "pending", reason: "crash" });
    expect(fixture.log.map((execution) => execution.dedupeKey)).toEqual(["matrix"]);
    expect(store.outbox.row(plan.effectId)?.status).toBe("done");
  });

  test("INV-OUTBOX-006: a probeable row is probed, never re-executed", async () => {
    const { plan, store, fixture, afterRecovery } = await restartAfter("effect_done_no_result_probeable");
    expect(childRuns(plan)).toBe(1);
    expect(afterRecovery).toMatchObject({ status: "in_flight", phase: "probe" });
    expect(fixture.log).toEqual([]);
    expect(store.outbox.row(plan.effectId)?.status).toBe("done");
  });

  test("INV-OUTBOX-002: a crash in the middle of committing effect.completed leaves a once row unknown", async () => {
    const { plan, fixture, atCrash, afterRecovery } = await restartAfter("result_mid_commit");
    expect(childRuns(plan)).toBe(1);
    expect(atCrash?.status).toBe("in_flight");
    expect(count(plan.path, "receipts", "name = 'effect.completed'")).toBe(0);
    expect(afterRecovery).toMatchObject({ status: "unknown", reason: "crash" });
    expect(fixture.log).toEqual([]);
  });

  test("INV-OUTBOX-006: a probeable row crashed while waiting for its probe keeps its probe round and is not re-executed", async () => {
    const { plan, store, fixture, atCrash, afterRecovery } = await restartAfter("probe_phase");
    expect(childRuns(plan)).toBe(1);
    expect(atCrash).toMatchObject({ status: "in_flight", phase: "probe" });
    expect(afterRecovery).toMatchObject({ status: "in_flight", phase: "probe", claimEpoch: atCrash?.claimEpoch });
    expect(fixture.log).toEqual([]);
    expect(store.outbox.row(plan.effectId)?.status).toBe("done");
  });
});

describe("a SIGKILL in the middle of recovery", () => {
  test.each<RecoveryStep | "inside_in_flight">([...RECOVERY_STEPS, "inside_in_flight"])(
    "INV-OUTBOX-002: killed at %s, the next start completes recovery with nothing applied or executed twice",
    async (step) => {
      const { plan, store, fixture } = await restartAfter("mid_recovery", { recoveryStep: step });
      const statuses = Object.fromEntries(
        query(plan.path, "SELECT dedupe_key, status FROM outbox").map((row) => [
          String(row["dedupe_key"]),
          row["status"],
        ]),
      );
      expect(statuses).toEqual({
        claimed: "done",
        [`in-flight-${FX.once}`]: "unknown",
        [`in-flight-${FX.idempotent}`]: "done",
        [`in-flight-${FX.probeable}`]: "done",
        pending: "done",
      });
      expect(count(plan.path, "audit", "decider = 'rule:fixture.unknown'")).toBe(1);
      expect(count(plan.path, "audit", "decider = 'rule:fixture.timer'")).toBe(1);
      expect(count(plan.path, "audit", "decider = 'rule:test.recovery_hook'")).toBe(1);
      expect(query(plan.path, "SELECT holder FROM leases")).toEqual([{ holder: null }]);
      expect(fixture.log.map((execution) => execution.dedupeKey).toSorted()).toEqual([
        "claimed",
        `in-flight-${FX.idempotent}`,
        "pending",
      ]);
      expect(store.outbox.row(plan.effectId)?.status).toBe("unknown");
    },
  );
});

test("a second writer in another OS process is refused with store_locked; the lock goes when that process dies", async () => {
  const path = tempDb();
  const holder = Bun.spawn({
    cmd: [process.execPath, CRASH_CHILD, "hold_lock", path],
    env: { ...process.env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = holder.stdout.getReader();
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toBe("ready\n");
  let refused: unknown;
  try {
    Store.open({ path, registry: fixtureRegistry().registry, ports: fakePorts() }).close();
  } catch (error) {
    refused = error;
  }
  expect(isStoreError(refused, "store_locked")).toBe(true);
  holder.kill("SIGKILL");
  await holder.exited;
  const store = Store.open({ path, registry: fixtureRegistry().registry, ports: fakePorts() });
  expect(store.health).toBe("ok");
  store.close();
});
