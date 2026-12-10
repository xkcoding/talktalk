// Fault-injection suite (spec "One transaction per command"; INV-STORE-001): crash the commit of a
// command that changes two state rows and enqueues two effects after each of its statements and
// before COMMIT — in-process (a thrown fault) or in a child process (SIGKILL) — and count partial
// commits on the reopened file.
import { fakePorts } from "../../kernel/fakes.ts";
import { CRASH_CHILD, runCrashPlan, type CrashPlan } from "./crash-child.ts";
import { count, query, tempDb } from "./fixture.ts";

export class InjectedCrash extends Error {
  readonly code = "SQLITE_IOERR";
}

const throwCrash = (): never => {
  throw new InjectedCrash("injected crash");
};

let planSeq = 0;

export function planFor(scenario: CrashPlan["scenario"], extra: Partial<CrashPlan> = {}): CrashPlan {
  planSeq += 1;
  const ids = fakePorts(0x7000_0000 + planSeq).ids; // never the seed of the store under test
  const path = tempDb();
  return {
    path,
    scenario,
    commandId: ids.id("cmd"),
    effectId: ids.id("effect"),
    effectsLog: `${path}.effects.log`,
    ...extra,
  };
}

/** Run `plan` in a child `bun` process that SIGKILLs itself at the crash point. */
export async function spawnCrash(
  plan: CrashPlan,
): Promise<{ readonly signal: string | null; readonly stderr: string }> {
  const child = Bun.spawn({
    cmd: [process.execPath, CRASH_CHILD, JSON.stringify(plan)],
    env: { ...process.env },
    stdout: "ignore",
    stderr: "pipe",
  });
  await child.exited;
  const signal = child.signalCode === null ? null : String(child.signalCode);
  return { signal, stderr: await new Response(child.stderr).text() };
}

/** Rows of the target command found after the crash (0 = no partial commit). */
export function targetRows(plan: CrashPlan): number {
  const touched = query(plan.path, "SELECT COUNT(*) AS n FROM fixture_tasks WHERE version <> 1")[0]?.["n"];
  return (
    count(plan.path, "receipts", "command_id = ?", plan.commandId) +
    count(plan.path, "audit", "command_id = ?", plan.commandId) +
    count(plan.path, "outbox") +
    Number(touched ?? 0)
  );
}

export interface FaultReport {
  readonly points: number;
  readonly partialCommits: number;
  readonly notKilled: number;
}

/** Crash points: statements 1..n of the target transaction, then just before COMMIT. */
export async function crashPoints(): Promise<(number | "commit")[]> {
  const statements = await runCrashPlan(planFor("commit"), () => undefined, fakePorts());
  return [...Array.from({ length: statements }, (_, i) => i + 1), "commit"];
}

export async function faultInjection(mode: "throw" | "sigkill"): Promise<FaultReport> {
  const points = await crashPoints();
  let partialCommits = 0;
  let notKilled = 0;
  for (const crashAt of points) {
    const plan = planFor("commit", { crashAt });
    if (mode === "throw") await runCrashPlan(plan, throwCrash, fakePorts());
    else if ((await spawnCrash(plan)).signal !== "SIGKILL") notKilled += 1;
    if (targetRows(plan) > 0) partialCommits += 1;
  }
  return { points: points.length, partialCommits, notKilled };
}
