// Lane stop and the command tree kill (spec "Lane stop"). Stop: close `tt.sock`, journal the stop
// request, terminate the agent's whole process tree (SIGTERM, SIGKILL after the bound) so the exit
// record ends the journal, wait until it is acknowledged (while a core is attached) or the bound
// elapses, then exit. The tree kill keeps
// the agent alive: it is codex-adapter's cancel fallback after `turn/interrupt` and
// `backgroundTerminals/clean` (S4: interrupt leaves running commands alive).
import type { Scheduler } from "../../kernel/ports.ts";
import type { LaneHost } from "./lane-host.ts";
import { descendants, systemProcessTable, type ProcessTable } from "./tree.ts";

export const STOP_BOUND_MS = 5_000;

const table = (host: LaneHost): ProcessTable => host.options.processes ?? systemProcessTable;

/** Waits for `done` or the bound, whichever comes first; true when `done` won. */
function within(scheduler: Scheduler, ms: number, done: Promise<unknown>): Promise<boolean> {
  return new Promise((resolve) => {
    const cancel = scheduler.after(ms, () => resolve(false));
    void done.then(() => {
      cancel();
      resolve(true);
      return undefined;
    });
  });
}

/** Command processes of the agent: its descendants, the agent itself excluded. */
export function commandProcesses(host: LaneHost): number[] {
  const agent = host.agent;
  return agent?.running === true ? descendants(table(host).list(), agent.process.pid) : [];
}

/** Kills every descendant of the agent (not the agent) and journals the kill as a meta record. */
export async function killCommandTree(
  host: LaneHost,
  scheduler: Scheduler,
  boundMs = STOP_BOUND_MS,
): Promise<number[]> {
  const pids = commandProcesses(host);
  await terminate(table(host), pids, scheduler, boundMs);
  await host.record({ dir: "meta", event: "tree.killed", detail: { pids } });
  return pids;
}

async function terminate(processes: ProcessTable, pids: readonly number[], scheduler: Scheduler, boundMs: number) {
  const alive = pids.filter((pid) => processes.kill(pid, "SIGTERM"));
  if (alive.length === 0) return;
  await new Promise<void>((resolve) => scheduler.after(Math.min(boundMs, 500), resolve));
  for (const pid of alive) processes.kill(pid, "SIGKILL");
}

export interface StopOptions {
  readonly scheduler: Scheduler;
  readonly boundMs?: number;
  /** Runs first: closes `tt.sock` and refuses further calls. */
  readonly closeTt?: () => void;
  /** Ends the lane host process. */
  readonly exit: () => void;
}

const stopping = new WeakSet<LaneHost>();

export async function stopLane(host: LaneHost, reason: string, options: StopOptions): Promise<void> {
  if (stopping.has(host)) return;
  stopping.add(host);
  const bound = options.boundMs ?? STOP_BOUND_MS;
  options.closeTt?.();
  await host.record({ dir: "meta", event: "lane.stopped", detail: { reason } });
  const agent = host.agent;
  if (agent?.running === true) {
    const processes = table(host);
    const tree = [...descendants(processes.list(), agent.process.pid), agent.process.pid];
    for (const pid of tree) processes.kill(pid, "SIGTERM");
    if (!(await within(options.scheduler, bound, agent.done))) {
      for (const pid of tree) processes.kill(pid, "SIGKILL");
      await agent.done;
    }
  }
  // The exit record is the journal's last; wait for its acknowledgement while a core is attached.
  const head = host.options.journal.head;
  if (host.attached) await within(options.scheduler, bound, host.options.forwarder.whenAcked(head));
  host.options.log?.("lane.stopped", { reason, offset: head });
  options.exit();
}

/** Registers the core's control frames: stop, command tree list/kill, start a new agent process. */
export function installControl(host: LaneHost, options: StopOptions): void {
  host.on("lane.stop", (frame) => stopLane(host, frame.reason, options));
  host.on("lane.processes?", async (frame, link) => {
    const pids = frame.op === "kill" ? await killCommandTree(host, options.scheduler) : commandProcesses(host);
    link.port.send({ type: "lane.processes", requestId: frame.requestId, op: frame.op, pids });
  });
  host.on("lane.startAgent", async () => {
    try {
      await host.startAgent();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await host.record({ dir: "meta", event: "process.start_failed", detail: { reason } });
    }
  });
}
