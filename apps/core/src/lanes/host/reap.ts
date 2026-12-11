// Killing lane processes (spec "Lane stop", design D9), shared by lane stop, the command tree kill
// and `stopAllLaneHosts`. SIGTERM every live member, re-sweeping (and signalling newcomers) until
// all are gone or the bound elapses; then freeze what is left with SIGSTOP, re-sweeping until a
// sweep finds nothing new (a stopped process cannot fork), and SIGKILL every member; finally wait,
// bounded, until the process table shows none of them alive. The agent exiting early never skips
// any step: membership, not the agent's tree, decides what is killed.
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
  const targets = () => members.sweep().filter((pid) => !spare.has(pid));
  const sleep = () => new Promise<void>((resolve) => scheduler.after(POLL_MS, resolve));
  const until = async (done: () => boolean) => {
    for (let waited = 0; waited < boundMs && !done(); waited += POLL_MS) await sleep();
  };

  const term = () => {
    const pids = targets();
    for (const pid of pids.filter((each) => !signalled.has(each))) {
      processes.kill(pid, "SIGTERM");
      signalled.add(pid);
    }
    return pids.length === 0;
  };
  await until(term);

  const stopped = new Set<number>();
  for (let round = 0; round < FREEZE_ROUNDS; round += 1) {
    const fresh = targets().filter((pid) => !stopped.has(pid));
    if (fresh.length === 0) break;
    for (const pid of fresh) {
      processes.kill(pid, "SIGSTOP");
      stopped.add(pid);
      signalled.add(pid);
    }
  }
  const kill = () => {
    const pids = targets();
    for (const pid of pids) processes.kill(pid, "SIGKILL");
    return pids.length === 0;
  };
  if (!kill()) await until(kill);
  return [...signalled];
}
