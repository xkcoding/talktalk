// In-process lane host + endpoint pairs for unit tests: a real journal in a temp control dir, a
// real store, frames over an in-memory pair, and the fake agent (or a scripted one) as the agent.
import path from "node:path";

import type { LaneId } from "@talktalk/protocol";

import { fakePorts, type FakePorts } from "../../kernel/fakes.ts";
import { systemPorts, type Scheduler } from "../../kernel/ports.ts";
import type { Store } from "../../store/store.ts";
import { LaneEndpoint, type TtHandler } from "../endpoint/endpoint.ts";
import { Liveness } from "../endpoint/liveness.ts";
import { framePair } from "../frames.ts";
import { spawnAgent, type AgentLauncher } from "../host/agent.ts";
import { Forwarder } from "../host/forwarder.ts";
import { LaneHost } from "../host/lane-host.ts";
import { installControl } from "../host/stop.ts";
import { AckState, ackedOffsetFile } from "../journal/acked.ts";
import { DurableJournal } from "../journal/durable.ts";
import { openJournalFile, type JournalFile } from "../journal/file.ts";
import { Journal } from "../journal/journal.ts";
import { ackedPath, hashToken, journalPath, writeLaneRecord } from "../records.ts";
import { FAKE_AGENT_ENTRY } from "./fake-agent.ts";
import { auditSink, LANE_A, openLaneStore, tempDir } from "./support.ts";

export const TOKEN_A = "a".repeat(64);
export const TOKEN_B = "b".repeat(64);

export function fakeAgentLauncher(
  cwd: string,
  args: readonly string[] = [],
  env: Record<string, string> = {},
): AgentLauncher {
  return {
    launch: () =>
      spawnAgent({ argv: [process.execPath, FAKE_AGENT_ENTRY, ...args], env: { PATH: "/usr/bin:/bin", ...env }, cwd }),
  };
}

export interface HostRig {
  readonly dir: string;
  readonly controlDir: string;
  readonly ports: FakePorts;
  readonly host: LaneHost;
  readonly journal: Journal;
  readonly endpoint: LaneEndpoint;
  readonly store: Store;
  readonly liveness: Liveness;
  /** Resolves when the stop sequence ends the (simulated) lane host process. */
  readonly stopped: Promise<void>;
  /** Connects the host to the endpoint over a fresh in-memory pair. */
  connect(): ReturnType<typeof framePair>;
}

export async function hostRig(
  options: {
    readonly laneId?: LaneId;
    readonly token?: string;
    readonly launcher?: (dir: string) => AgentLauncher;
    readonly file?: (real: JournalFile) => JournalFile;
    readonly redact?: (line: string) => string;
    readonly tt?: TtHandler;
    /** Whether the lane host process counts as alive for liveness (default: true). */
    readonly alive?: () => boolean;
    /**
     * The stop sequence's scheduler and bound. Stop waits for real processes to die, so it runs on
     * the system scheduler (default) with a short bound (default 1 s), like `stopAllLaneHosts`.
     */
    readonly stopScheduler?: Scheduler;
    readonly stopBoundMs?: number;
  } = {},
): Promise<HostRig> {
  const laneId = options.laneId ?? LANE_A;
  const dir = tempDir("host");
  const controlDir = path.join(dir, "ctl");
  const ports = fakePorts();
  writeLaneRecord(controlDir, {
    laneId,
    tokenHash: hashToken(TOKEN_A),
    hostPid: null,
    hostStart: null,
    agentRealPath: null,
  });
  const real = openJournalFile(journalPath(controlDir, laneId));
  const journal = Journal.open(options.file?.(real) ?? real);
  const holder: { host?: LaneHost } = {};
  const durable = new DurableJournal(journal, {
    ...ports,
    retryMs: 100,
    onAvailability: () => holder.host?.sendToCore(holder.host.status(null)),
  });
  const host = new LaneHost({
    laneId,
    token: options.token ?? TOKEN_A,
    hostPid: process.pid,
    journal: durable,
    forwarder: new Forwarder(journal, new AckState(ackedOffsetFile(ackedPath(controlDir, laneId)))),
    launcher: options.launcher?.(dir) ?? fakeAgentLauncher(dir),
    clock: ports.clock,
    scheduler: ports.scheduler,
    redact: options.redact ?? ((line) => line),
  });
  holder.host = host;
  const store = await openLaneStore(path.join(controlDir, "core.db"), ports);
  const endpoint = new LaneEndpoint({
    store,
    controlDir,
    ports,
    sink: auditSink,
    ...(options.tt === undefined ? {} : { tt: options.tt }),
  });
  const exit: { resolve?: () => void } = {};
  const stopped = new Promise<void>((resolve) => (exit.resolve = resolve));
  installControl(host, {
    scheduler: options.stopScheduler ?? systemPorts().scheduler,
    boundMs: options.stopBoundMs ?? 1_000,
    exit: () => exit.resolve?.(),
  });
  const liveness = new Liveness(endpoint, {
    store,
    controlDir,
    scheduler: ports.scheduler,
    alive: options.alive ?? (() => true),
  });
  return {
    dir,
    controlDir,
    ports,
    host,
    journal,
    endpoint,
    store,
    liveness,
    stopped,
    connect() {
      const pair = framePair();
      endpoint.accept(pair[1]);
      host.attach(pair[0]);
      return pair;
    },
  };
}
