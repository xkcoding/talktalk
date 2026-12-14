// Composition of one lane host process: journal, acknowledged offset, forwarder, the agent and the
// connection to the core's lane-host socket (reconnecting with the protocol backoff, 250 ms
// doubling to 5 s, on the injected scheduler). The production entry (entry.ts) and the test entry
// share it; only the agent launcher differs, and production always launches sandboxed.
import path from "node:path";

import { FRAME_LIMITS } from "@talktalk/protocol";

import type { Clock, Scheduler } from "../../kernel/ports.ts";
import { frameHandlers } from "../frames.ts";
import { AckState, ackedOffsetFile } from "../journal/acked.ts";
import { DurableJournal } from "../journal/durable.ts";
import { openJournalFile } from "../journal/file.ts";
import { Journal } from "../journal/journal.ts";
import { ackedPath, journalPath, laneDir, membersPath } from "../records.ts";
import { TtServer } from "../tt-server/server.ts";
import type { AgentLauncher } from "./agent.ts";
import type { LaneEnvelope } from "./envelope.ts";
import type { ForwardHooks } from "./forward-hooks.ts";
import { Forwarder } from "./forwarder.ts";
import { LaneHost } from "./lane-host.ts";
import { LaneMembers } from "./members.ts";
import { installControl, stopLane } from "./stop.ts";
import { systemProcessTable } from "./tree.ts";

export interface RunLaneHostOptions {
  readonly envelope: LaneEnvelope;
  readonly launcher: AgentLauncher;
  readonly forwardHooks?: ForwardHooks;
  readonly redact: (line: string) => string;
  readonly clock: Pick<Clock, "wallMs" | "monotonicMs">;
  readonly scheduler: Scheduler;
  readonly hostPid: number;
  readonly log?: (event: string, detail?: Readonly<Record<string, unknown>>) => void;
  /** Ends the process after a stop (default: exit 0). */
  readonly exit?: () => void;
  /** The lane's `tt.sock` (socket path and worktree); identity comes from the envelope. */
  readonly tt?: { readonly socketPath: string; readonly worktree: string };
}

const JOURNAL_RETRY_MS = 1_000;
const BACKOFF_FIRST_MS = 250;
const BACKOFF_CAP_MS = 5_000;

export interface RunningLaneHost {
  readonly host: LaneHost;
  /** The stop sequence (SIGTERM and uninstall use reason `shutdown`). */
  stop(reason: string): Promise<void>;
}

export async function runLaneHost(options: RunLaneHostOptions): Promise<RunningLaneHost> {
  const { envelope } = options;
  const journal = Journal.open(openJournalFile(journalPath(envelope.controlDir, envelope.laneId)));
  const ack = new AckState(ackedOffsetFile(ackedPath(envelope.controlDir, envelope.laneId)));
  const holder: { host?: LaneHost } = {};
  const durable = new DurableJournal(journal, {
    clock: options.clock,
    scheduler: options.scheduler,
    retryMs: JOURNAL_RETRY_MS,
    onAvailability: () => holder.host?.sendToCore(holder.host.status(null)),
  });
  const host = new LaneHost({
    laneId: envelope.laneId,
    token: envelope.token,
    hostPid: options.hostPid,
    journal: durable,
    forwarder: new Forwarder(journal, ack),
    launcher: options.launcher,
    ...(options.forwardHooks === undefined ? {} : { forwardHooks: options.forwardHooks }),
    members: new LaneMembers(systemProcessTable, { file: membersPath(envelope.controlDir, envelope.laneId) }),
    clock: options.clock,
    scheduler: options.scheduler,
    redact: options.redact,
    ...(options.log === undefined ? {} : { log: options.log }),
  });
  holder.host = host;
  try {
    await host.startAgent();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await host.record({ dir: "meta", event: "process.start_failed", detail: { reason } });
  }
  const state = { stopped: false, delay: BACKOFF_FIRST_MS };
  const connect = (): void => {
    if (state.stopped) return;
    const retry = () => {
      if (state.stopped) return;
      options.scheduler.after(state.delay, connect);
      state.delay = Math.min(state.delay * 2, BACKOFF_CAP_MS);
    };
    Bun.connect({
      unix: envelope.coreSocket,
      socket: frameHandlers(FRAME_LIMITS.lane, (frames) => {
        state.delay = BACKOFF_FIRST_MS;
        frames.onClose(retry);
        host.attach(frames);
      }),
    }).catch(retry);
  };
  const exit = () => {
    state.stopped = true;
    (options.exit ?? (() => process.exit(0)))();
  };
  const tt =
    options.tt === undefined
      ? undefined
      : await TtServer.start(host, {
          ...options.tt,
          artifactDir: path.join(laneDir(envelope.controlDir, envelope.laneId), "artifacts"),
          taskId: envelope.taskId,
          attemptId: envelope.attemptId,
          generation: envelope.generation,
        });
  const control = { scheduler: options.scheduler, exit, closeTt: () => void tt?.close() };
  installControl(host, control);
  connect();
  return { host, stop: (reason) => stopLane(host, reason, control) };
}
