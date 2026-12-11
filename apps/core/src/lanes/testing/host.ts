// In-process lane host + endpoint pairs for unit tests: a real journal in a temp control dir, a
// real store, frames over an in-memory pair, and the fake agent (or a scripted one) as the agent.
import path from "node:path";

import type { LaneId } from "@talktalk/protocol";

import { fakePorts, type FakePorts } from "../../kernel/fakes.ts";
import { LaneEndpoint, type TtHandler } from "../endpoint/endpoint.ts";
import { framePair } from "../frames.ts";
import { spawnAgent, type AgentLauncher } from "../host/agent.ts";
import { Forwarder } from "../host/forwarder.ts";
import { LaneHost } from "../host/lane-host.ts";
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
  return {
    dir,
    controlDir,
    ports,
    host,
    journal,
    endpoint,
    connect() {
      const pair = framePair();
      endpoint.accept(pair[1]);
      host.attach(pair[0]);
      return pair;
    },
  };
}
