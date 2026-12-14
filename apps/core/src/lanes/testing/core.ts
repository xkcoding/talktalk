// A minimal core for lane tests: a Unix listener (C5 owns the real one) handing connections to a
// LaneEndpoint over a real store, plus helpers to await endpoint events and to build lane starts.
import fs from "node:fs";
import path from "node:path";

import { FRAME_LIMITS, type LaneId } from "@talktalk/protocol";

import { fakePorts } from "../../kernel/fakes.ts";
import type { Ports } from "../../kernel/ports.ts";
import { LaneEndpoint, type EndpointEvent, type TtHandler } from "../endpoint/endpoint.ts";
import { frameHandlers } from "../frames.ts";
import type { LaneEnvelope } from "../host/envelope.ts";
import type { StartLaneRequest } from "../start.ts";
import { FAKE_AGENT_ENTRY } from "./fake-agent.ts";
import { HOST_ENTRY } from "./host-entry.ts";
import { auditSink, openLaneStore } from "./support.ts";

/** A short real-path root with an optional workspace-local base. Socket paths must stay under 104 bytes. */
export function shortRoot(): string {
  const base = process.env["TT_TEST_SOCKET_ROOT"];
  return fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(base ?? "/tmp"), base ? "s" : "ttl-")));
}

export interface TestCore {
  readonly endpoint: LaneEndpoint;
  readonly socket: string;
  stop(): void;
}

export async function startTestCore(options: {
  readonly root: string;
  readonly ports?: Ports;
  readonly tt?: TtHandler;
  /** Default `<root>/ctl`. */
  readonly controlDir?: string;
}): Promise<TestCore> {
  const ports = options.ports ?? fakePorts();
  const controlDir = options.controlDir ?? path.join(options.root, "ctl");
  fs.mkdirSync(path.join(controlDir, "run"), { recursive: true, mode: 0o700 });
  const store = await openLaneStore(path.join(controlDir, "core.db"), ports);
  const endpoint = new LaneEndpoint({
    store,
    controlDir,
    ports,
    sink: auditSink,
    ...(options.tt === undefined ? {} : { tt: options.tt }),
  });
  const socket = path.join(controlDir, "run", "lanes.sock");
  const listener = Bun.listen({
    unix: socket,
    socket: frameHandlers(FRAME_LIMITS.lane, (frames) => endpoint.accept(frames)),
  });
  return {
    endpoint,
    socket,
    stop() {
      listener.stop(true);
      store.close();
    },
  };
}

/** Resolves with the first endpoint event that matches. */
export function nextEvent(endpoint: LaneEndpoint, match: (event: EndpointEvent) => boolean): Promise<EndpointEvent> {
  return new Promise((resolve) => {
    const off = endpoint.onEvent((event) => {
      if (!match(event)) return;
      off();
      resolve(event);
    });
  });
}

export const TASK = "task_01JF0000000000000000000001";
export const ATTEMPT = "attempt_01JF0000000000000000000001";

/** A start request for a lane host running the test entry with the fake agent. */
export function fakeLaneStart(
  root: string,
  laneId: LaneId,
  agentArgs: readonly string[] = [],
  overrides: Partial<Omit<LaneEnvelope, "token">> = {},
): StartLaneRequest {
  const controlDir = path.join(root, "ctl");
  return {
    hostArgv: [process.execPath, HOST_ENTRY],
    hostEnv: { PATH: "/usr/bin:/bin", TMPDIR: path.join(root, "tmp") },
    agentRealPath: process.execPath,
    random: { bytes: (count) => crypto.getRandomValues(new Uint8Array(count)) },
    envelope: {
      laneId,
      taskId: TASK,
      attemptId: ATTEMPT,
      generation: 1,
      controlDir,
      coreSocket: path.join(controlDir, "run", "lanes.sock"),
      agent: { argv: [process.execPath, FAKE_AGENT_ENTRY, ...agentArgs], env: { PATH: "/usr/bin:/bin" }, cwd: root },
      secrets: {},
      launch: {},
      ...overrides,
    },
  };
}
