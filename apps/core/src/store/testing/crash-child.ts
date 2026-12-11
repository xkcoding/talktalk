// Crash harness (design.md D12). `runCrashPlan` drives a store on a real file up to a crash point
// and then calls `crash()`: in a child process that is `SIGKILL` (a real crash: no rollback code,
// no cleanup runs); in-process tests pass a function that throws. Run as a script, it reads the
// plan from argv and kills itself, so the parent can reopen the file in a fresh process state.
import { appendFileSync } from "node:fs";

import type { CommandId, EffectId } from "@talktalk/protocol";

import { systemPorts, type Ports } from "../../kernel/ports.ts";
import { resultHandler } from "../outbox-rules.ts";
import { runRecovery, type RecoveryStep } from "../recovery.ts";
import { Store } from "../store.ts";
import { OutboxWorker } from "../worker.ts";
import { commitWrites, createTask, effect, enqueue, fixtureRegistry, FX } from "./fixture.ts";

export const CRASH_CHILD = import.meta.path;

const MATRIX_POINTS = [
  "before_commit",
  "after_commit",
  "pending",
  "claimed",
  "in_flight_idempotent",
  "in_flight_probeable",
  "in_flight_once",
  "effect_done_no_result",
  "effect_done_no_result_idempotent",
  "effect_done_no_result_probeable",
  "result_mid_commit",
  "probe_phase",
  "hookless_unknown_after_commit",
  "mid_recovery",
] as const;
export type MatrixPoint = (typeof MATRIX_POINTS)[number];

export interface CrashPlan {
  readonly path: string;
  readonly scenario: "commit" | MatrixPoint;
  /** Target command id (known to the parent so it can resend it). */
  readonly commandId: CommandId;
  /** Effect id of the scenario's outbox row. */
  readonly effectId: EffectId;
  /** `commit` scenario: crash after statement n of the target transaction; `commit` = just before COMMIT. */
  readonly crashAt?: number | "commit";
  /** Executions of the child's executors are appended here (one JSON line each). */
  readonly effectsLog: string;
  /**
   * `mid_recovery`: crash right after this recovery step; `inside_in_flight` crashes inside
   * recovery.in_flight after the first row's write, before its COMMIT; `module_hooks` crashes inside
   * a module recovery hook, after the hook's own command committed.
   */
  readonly recoveryStep?: RecoveryStep | "inside_in_flight";
}

/** Points driven through the real worker; the crash happens inside its executor, commit or probe. */
const WORKER_POINTS: Partial<Record<MatrixPoint, string>> = {
  effect_done_no_result: FX.once,
  effect_done_no_result_idempotent: FX.idempotent,
  effect_done_no_result_probeable: FX.probeable,
  result_mid_commit: FX.once,
  probe_phase: FX.probeable,
};

/** The target of the `commit` scenario: two state changes and two effects in one command. */
function twoRowsTwoEffects(plan: Pick<CrashPlan, "effectId">) {
  return {
    result: { ok: true },
    changes: [
      { op: "update", entity: "task", id: "task_a", expectedVersion: 1, state: "running", decider: "rule:crash.start" },
      { op: "update", entity: "task", id: "task_b", expectedVersion: 1, state: "running", decider: "rule:crash.start" },
    ],
    effects: [
      { ...effect(FX.once, "crash-a"), id: plan.effectId },
      { ...effect(FX.idempotent, "crash-b"), serialKey: "attempt:crash" },
    ],
  } as const;
}

const TYPE_OF: Partial<Record<MatrixPoint, string>> = {
  in_flight_idempotent: FX.idempotent,
  in_flight_probeable: FX.probeable,
};

/** The command of the `before_commit` / `after_commit` points; the parent resends exactly this. */
export function matrixCommand(plan: Pick<CrashPlan, "commandId" | "scenario" | "effectId">) {
  const command = { commandId: plan.commandId, name: "crash.target", args: { plan: plan.scenario }, actor: "owner" };
  const handler = () => ({ result: { ok: true }, changes: twoRowsTwoEffects(plan).changes.slice(0, 1) });
  return { command, handler };
}

const reconnected = () => ({
  result: null,
  audit: [{ entity: "lane", id: "lane_reconnected", to: "reconnected", decider: "rule:test.recovery_hook" }],
});

/** The command a module recovery hook commits in `mid_recovery` (the parent registers the same). */
export function recoveryHookCommand(plan: Pick<CrashPlan, "commandId">) {
  const command = { commandId: plan.commandId, name: "lanes.reconnect", args: {}, actor: "code:lanes" };
  return { command, handler: reconnected };
}

/** Returns the number of statements the target transaction ran (when it did not crash). */
export async function runCrashPlan(plan: CrashPlan, crash: () => void, ports: Ports = systemPorts()): Promise<number> {
  let armed = false;
  let crashOnNextStatement = false;
  let statements = 0;
  const fixture = fixtureRegistry();
  fixture.controls.onExecute = (execution) => appendFileSync(plan.effectsLog, `${JSON.stringify(execution)}\n`);
  const store = Store.open({
    path: plan.path,
    registry: fixture.registry,
    ports,
    hooks: {
      afterStatement: (index) => {
        if (crashOnNextStatement) crash();
        if (!armed) return;
        statements = index;
        if (plan.crashAt === index) crash();
      },
      beforeCommit: () => {
        if (armed && (plan.crashAt === "commit" || plan.scenario === "before_commit")) crash();
      },
      afterCommit: () => {
        if (armed && (plan.scenario === "after_commit" || plan.scenario === "hookless_unknown_after_commit")) crash();
      },
    },
  });
  await commitWrites(store, {
    changes: [...(createTask("task_a").changes ?? []), ...(createTask("task_b").changes ?? [])],
  });
  if (plan.scenario === "commit" || plan.scenario === "before_commit" || plan.scenario === "after_commit") {
    const { command, handler } = matrixCommand(plan);
    armed = true;
    await (plan.scenario === "commit"
      ? store.commit(command, () => twoRowsTwoEffects(plan))
      : store.commit(command, handler));
    armed = false;
    store.close();
    return statements;
  }
  if (plan.scenario === "mid_recovery") {
    await leaveCrashedState(store, plan);
    store.close();
    let insideInFlight = false;
    const { command, handler } = recoveryHookCommand(plan);
    fixture.registry.registerRecoveryHook("lanes", 10, async (ctx) => {
      await ctx.commit(command, handler);
      if (plan.recoveryStep === "module_hooks") crash();
    });
    const restarted = Store.open({
      path: plan.path,
      registry: fixture.registry,
      ports,
      hooks: { afterStatement: (_index, label) => (insideInFlight && label === "outbox.update" ? crash() : undefined) },
    });
    await runRecovery(restarted, {
      afterStep: (step) => {
        if (plan.recoveryStep === "inside_in_flight" && step === "expire_leases") insideInFlight = true;
        if (step === plan.recoveryStep) crash();
      },
    });
    restarted.close();
    return statements;
  }
  if (plan.scenario === "hookless_unknown_after_commit") {
    // An unregistered type has no onUnknown hook: its ambiguous result makes it a hookless unknown.
    await enqueue(store, { ...effect(FX.unregistered, "matrix"), id: plan.effectId, subject: "task_secretless" });
    const epoch = (await store.outbox.claim(plan.effectId, "child", 60_000)) ?? 0;
    await store.outbox.markInFlight(plan.effectId, epoch, "child");
    const args = { outboxId: plan.effectId, claimEpoch: epoch, result: { kind: "ambiguous" as const } };
    armed = true;
    await store.commitInternal(
      { commandId: plan.commandId, name: "effect.ambiguous", args, actor: "code:child" },
      resultHandler(fixture.registry, args),
    );
    store.close();
    return statements;
  }
  const workerType = WORKER_POINTS[plan.scenario];
  if (workerType !== undefined) {
    // The executor has done its external effect (logged by onExecute) when the outcome is asked for.
    if (plan.scenario === "result_mid_commit") {
      fixture.controls.outcome = () => ((crashOnNextStatement = true), { kind: "completed" });
    } else if (plan.scenario === "probe_phase") {
      fixture.controls.outcome = () => ({ kind: "ambiguous" });
      fixture.controls.probe = () => (crash(), { kind: "confirmed" });
    } else {
      fixture.controls.outcome = () => (crash(), { kind: "completed" });
    }
    await enqueue(store, { ...effect(workerType, "matrix"), id: plan.effectId });
    const worker = new OutboxWorker(store, { id: "child" });
    worker.start();
    await worker.idle();
    crash();
    store.close();
    return statements;
  }
  await enqueue(store, { ...effect(TYPE_OF[plan.scenario] ?? FX.once, "matrix"), id: plan.effectId });
  if (plan.scenario !== "pending") {
    const epoch = await store.outbox.claim(plan.effectId, "child", 60_000);
    if (plan.scenario !== "claimed" && epoch !== undefined)
      await store.outbox.markInFlight(plan.effectId, epoch, "child");
  }
  crash();
  store.close();
  return statements;
}

/** A database as a crashed core leaves it: claimed, in-flight (every class) and pending rows, a timer, a lease. */
async function leaveCrashedState(store: Store, plan: CrashPlan): Promise<void> {
  const claimed = await enqueue(store, effect(FX.once, "claimed"));
  await store.outbox.claim(claimed, "dead", 600_000);
  for (const type of [FX.once, FX.idempotent, FX.probeable]) {
    const id = type === FX.once ? plan.effectId : await enqueue(store, effect(type, `in-flight-${type}`));
    if (type === FX.once) await enqueue(store, { ...effect(type, `in-flight-${type}`), id });
    await store.outbox.markInFlight(id, (await store.outbox.claim(id, "dead", 600_000)) ?? 0, "dead");
  }
  await enqueue(store, effect(FX.once, "pending"));
  await commitWrites(store, {
    // dueAt 0: due on any clock (the parent restarts on fake time).
    timers: [{ op: "arm", id: "timer_a", kind: "fixture", subject: "s", dueAt: 0 }],
    leases: [{ op: "acquire", name: "final:/repo", holder: "dead", ttlMs: 3_600_000 }],
  });
}

/** `hold_lock <db>`: open the store, say "ready", and hold the writer lock until killed. */
async function holdLock(path: string): Promise<void> {
  const store = Store.open({ path, registry: fixtureRegistry().registry, ports: systemPorts() });
  process.stdout.write("ready\n");
  await Bun.stdin.text();
  store.close();
}

if (import.meta.main) {
  if (process.argv[2] === "hold_lock") await holdLock(process.argv[3] ?? "");
  else {
    const plan: CrashPlan = JSON.parse(process.argv[2] ?? "{}");
    await runCrashPlan(plan, () => process.kill(process.pid, "SIGKILL"));
  }
}
