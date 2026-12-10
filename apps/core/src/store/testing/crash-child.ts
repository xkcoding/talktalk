// Crash harness (design.md D12). `runCrashPlan` drives a store on a real file up to a crash point
// and then calls `crash()`: in a child process that is `SIGKILL` (a real crash: no rollback code,
// no cleanup runs); in-process tests pass a function that throws. Run as a script, it reads the
// plan from argv and kills itself, so the parent can reopen the file in a fresh process state.
import { appendFileSync } from "node:fs";

import type { CommandId, EffectId } from "@talktalk/protocol";

import { systemPorts, type Ports } from "../../kernel/ports.ts";
import { Store } from "../store.ts";
import { commitWrites, createTask, effect, enqueue, fixtureRegistry, FX } from "./fixture.ts";

export const CRASH_CHILD = import.meta.path;

export const MATRIX_POINTS = [
  "before_commit",
  "after_commit",
  "pending",
  "claimed",
  "in_flight_idempotent",
  "in_flight_probeable",
  "in_flight_once",
  "effect_done_no_result",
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
}

/** The target of the `commit` scenario: two state changes and two effects in one command. */
export function twoRowsTwoEffects(plan: Pick<CrashPlan, "effectId">) {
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

/** Returns the number of statements the target transaction ran (when it did not crash). */
export async function runCrashPlan(plan: CrashPlan, crash: () => void, ports: Ports = systemPorts()): Promise<number> {
  let armed = false;
  let statements = 0;
  const fixture = fixtureRegistry();
  fixture.controls.onExecute = (execution) => appendFileSync(plan.effectsLog, `${JSON.stringify(execution)}\n`);
  const store = Store.open({
    path: plan.path,
    registry: fixture.registry,
    ports,
    hooks: {
      afterStatement: (index) => {
        if (!armed) return;
        statements = index;
        if (plan.crashAt === index) crash();
      },
      beforeCommit: () => {
        if (armed && (plan.crashAt === "commit" || plan.scenario === "before_commit")) crash();
      },
      afterCommit: () => {
        if (armed && plan.scenario === "after_commit") crash();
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
  await enqueue(store, { ...effect(TYPE_OF[plan.scenario] ?? FX.once, "matrix"), id: plan.effectId });
  if (plan.scenario !== "pending") {
    const epoch = await store.outbox.claim(plan.effectId, "child", 60_000);
    if (plan.scenario !== "claimed" && epoch !== undefined) {
      const gate = await store.outbox.markInFlight(plan.effectId, epoch, "child");
      if (plan.scenario === "effect_done_no_result" && gate.ok)
        await fixture.registry.executor(FX.once)?.({ ...gate.row, claimEpoch: epoch, attempt: 1 });
    }
  }
  crash();
  store.close();
  return statements;
}

if (import.meta.main) {
  const plan: CrashPlan = JSON.parse(process.argv[2] ?? "{}");
  await runCrashPlan(plan, () => process.kill(process.pid, "SIGKILL"));
}
