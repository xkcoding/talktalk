// Lane stop and the command tree kill (spec "Lane stop", design D9). Stop: close `tt.sock`, queue
// the stop record (never awaited before the kill: a full disk must not delay it), kill every lane
// member (host/reap.ts: SIGTERM, bounded wait, freeze, SIGKILL; also when the agent exited at once
// or before the stop), then wait, each step bounded, for the agent's exit, its exit record, the
// stop record and the core's acknowledgement, and exit. Repeated stop requests share one sequence.
// The tree kill keeps the agent alive: it is codex-adapter's cancel fallback after
// `turn/interrupt` and `backgroundTerminals/clean` (S4: interrupt leaves running commands alive).
import type { Scheduler } from "../../kernel/ports.ts";
import type { LaneHost } from "./lane-host.ts";
import { reap } from "./reap.ts";
import { systemProcessTable, type ProcessTable } from "./tree.ts";

export const STOP_BOUND_MS = 5_000;

const table = (host: LaneHost): ProcessTable => host.options.processes ?? systemProcessTable;

/** Waits for `done` or the bound, whichever comes first; true when `done` won. */
function within(scheduler: Scheduler, ms: number, done: Promise<unknown>): Promise<boolean> {
  return new Promise((resolve) => {
    const cancel = scheduler.after(ms, () => resolve(false));
    void done.then(
      () => {
        cancel();
        resolve(true);
        return undefined;
      },
      () => {
        cancel();
        resolve(false);
        return undefined;
      },
    );
  });
}

/** Command processes: live lane members other than the running agent. */
function commandProcesses(host: LaneHost): number[] {
  const agent = host.agent?.running === true ? host.agent.process.pid : undefined;
  return host.members.sweep().filter((pid) => pid !== agent);
}

/** Kills every lane member except the agent and journals the kill as a meta record. */
export async function killCommandTree(
  host: LaneHost,
  scheduler: Scheduler,
  boundMs = STOP_BOUND_MS,
): Promise<number[]> {
  const agent = host.agent?.running === true ? host.agent.process.pid : undefined;
  const spare = new Set(agent === undefined ? [] : [agent]);
  const pids = await reap({ members: host.members, processes: table(host), scheduler, boundMs, spare });
  await host.record({ dir: "meta", event: "tree.killed", detail: { pids } });
  return pids;
}

export interface StopOptions {
  readonly scheduler: Scheduler;
  readonly boundMs?: number;
  /** Runs first: closes `tt.sock` and refuses further calls. */
  readonly closeTt?: () => void;
  /** Ends the lane host process. */
  readonly exit: () => void;
}

const stops = new WeakMap<LaneHost, Promise<void>>();

export function stopLane(host: LaneHost, reason: string, options: StopOptions): Promise<void> {
  const running = stops.get(host);
  if (running !== undefined) return running;
  const sequence = stopSequence(host, reason, options);
  stops.set(host, sequence);
  return sequence;
}

async function stopSequence(host: LaneHost, reason: string, options: StopOptions): Promise<void> {
  const { scheduler } = options;
  const bound = options.boundMs ?? STOP_BOUND_MS;
  options.closeTt?.();
  host.halt();
  // Queued first, so it orders before the exit record; awaited only after the kill, and bounded.
  const stopped = host.record({ dir: "meta", event: "lane.stopped", detail: { reason } });
  stopped.catch(() => undefined); // a closed journal is reported through `journaled` below
  const agent = host.agent;
  await reap({ members: host.members, processes: table(host), scheduler, boundMs: bound });
  if (agent !== undefined) {
    await within(scheduler, bound, agent.process.exited);
    await within(scheduler, bound, agent.done);
  }
  const journaled = await within(scheduler, bound, stopped);
  // The exit record is the journal's last; wait for its acknowledgement while a core is attached.
  const head = host.options.journal.head;
  if (journaled && host.attached) await within(scheduler, bound, host.options.forwarder.whenAcked(head));
  const persistError = host.members.persistError;
  if (persistError !== undefined) host.options.log?.("members.persist_failed", { error: persistError });
  host.options.log?.("lane.stopped", { reason, offset: head, journaled });
  options.exit();
}

/** Registers the core's control frames: stop, command tree list/kill, start a new agent process. */
export function installControl(host: LaneHost, options: StopOptions): void {
  host.on("lane.stop", (frame) => stopLane(host, frame.reason, options));
  host.on("lane.processes?", async (frame, link) => {
    const pids =
      frame.op === "kill" ? await killCommandTree(host, options.scheduler, options.boundMs) : commandProcesses(host);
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
