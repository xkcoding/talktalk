// Killing lane processes (spec "Lane stop", design D9), shared by lane stop, the command tree kill
// and `stopAllLaneHosts`. Every signal goes only to a recorded incarnation (pid + start time),
// confirmed while the target is stopped: SIGSTOP the members of a sweep, re-read the table, send
// the fatal signal to those still the recorded process (a stopped process can neither exit nor
// fork, so its pid cannot be reused before the signal lands) and SIGCONT any pid that turned out to
// be another process. Phases: SIGTERM rounds, re-sweeping and signalling newcomers, until all are
// gone or the bound elapses; then SIGSTOP to a fixpoint (a sweep finds nothing new); then SIGKILL
// rounds until none is alive or the bound elapses. The agent exiting early never skips a step.
// Residual: a pid reused between a sweep and its SIGSTOP receives that SIGSTOP and, at once, a
// SIGCONT (it is never terminated); `ps` start times have one-second resolution.
import type { Scheduler } from "../../kernel/ports.ts";
import type { LaneMembers } from "./members.ts";
import type { ProcessTable } from "./tree.ts";

const POLL_MS = 50;
/** Rounds of SIGSTOP + sweep before the SIGKILL (each round a sweep that found new members). */
const FREEZE_ROUNDS = 32;

export interface ReapOptions {
  readonly members: LaneMembers;
  readonly processes: ProcessTable;
  readonly scheduler: Scheduler;
  readonly boundMs: number;
  /** Members that are not signalled (the agent, for the command tree kill). */
  readonly spare?: ReadonlySet<number>;
}

/** Kills every live lane member except `spare`; resolves with the pids it signalled. */
export async function reap(options: ReapOptions): Promise<number[]> {
  const { members, processes, scheduler, boundMs } = options;
  const spare = options.spare ?? new Set<number>();
  const signalled = new Set<number>();
  const stopped = new Set<number>();
  const targets = () => members.sweep().filter((pid) => !spare.has(pid));
  const sleep = () => new Promise<void>((resolve) => scheduler.after(POLL_MS, resolve));
  const until = async (done: () => boolean) => {
    for (let waited = 0; waited < boundMs && !done(); waited += POLL_MS) await sleep();
  };
  const freeze = (pids: readonly number[]) => {
    for (const pid of pids.filter((each) => !stopped.has(each))) {
      processes.kill(pid, "SIGSTOP");
      stopped.add(pid);
    }
  };
  /** `signal` to the confirmed incarnations among the stopped `pids`; SIGCONT to the rest. */
  const deliver = (pids: readonly number[], signal: "SIGTERM" | "SIGKILL") => {
    const confirmed = members.confirm(pids);
    for (const pid of pids) {
      if (confirmed.has(pid)) {
        processes.kill(pid, signal);
        signalled.add(pid);
      }
      if (!confirmed.has(pid) || signal === "SIGTERM") {
        processes.kill(pid, "SIGCONT");
        stopped.delete(pid);
      }
    }
  };

  const term = () => {
    const pids = targets();
    freeze(pids);
    deliver(pids, "SIGTERM");
    return pids.length === 0;
  };
  await until(term);
  for (let round = 0; round < FREEZE_ROUNDS; round += 1) {
    const fresh = targets().filter((pid) => !stopped.has(pid));
    if (fresh.length === 0) break;
    freeze(fresh);
  }
  const kill = () => {
    const pids = targets();
    freeze(pids);
    deliver(pids, "SIGKILL");
    return pids.length === 0;
  };
  if (!kill()) await until(kill);
  return [...signalled];
}
