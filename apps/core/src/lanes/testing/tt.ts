// tt.sock test support shared by the tt-server suites: a lane host rig with a TtServer on a short
// socket path, a call builder, a one-call client and the refusal audit waiter.
import fs from "node:fs";
import path from "node:path";

import { PROTOCOL_VERSION, type CallId } from "@talktalk/protocol";

import type { TtFrame, TtReply } from "../endpoint/endpoint.ts";
import { TtServer } from "../tt-server/server.ts";
import { ATTEMPT, nextEvent, shortRoot, TASK } from "./core.ts";
import { hostRig, type HostRig } from "./host.ts";
import { LANE_A, tempDir } from "./support.ts";

const roots: string[] = [];
/** Removes the socket roots the rigs created (call from the suite's afterAll). */
export function removeTtRoots(): void {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
}

export const CALL: CallId = "call_01JF0000000000000000000001";

export function ttCall(op: string, args: object, overrides: Record<string, unknown> = {}) {
  return {
    type: "tt.call",
    protocolVersion: PROTOCOL_VERSION,
    callId: CALL,
    taskId: TASK,
    attemptId: ATTEMPT,
    generation: 2,
    op,
    args,
    ...overrides,
  };
}

/** One call over the socket; resolves with the parsed reply, or `connect_failed`. */
export function send(socketPath: string, frame: object): Promise<Record<string, unknown> | "connect_failed"> {
  return new Promise((resolve) => {
    let text = "";
    Bun.connect({
      unix: socketPath,
      socket: {
        open: (socket) => void socket.write(`${JSON.stringify(frame)}\n`),
        data: (_socket, chunk) => void (text += Buffer.from(chunk).toString()),
        close: () => resolve(text === "" ? "connect_failed" : JSON.parse(text.trim())),
      },
    }).catch(() => resolve("connect_failed"));
  });
}

export async function rigWithTt(
  handler: (call: TtFrame) => TtReply | "deferred" = () => ({ ok: true, value: { applied: true } }),
  redact?: (line: string) => string,
  onArtifactComponent?: (worktree: string, depth: number) => void,
) {
  const calls: TtFrame[] = [];
  const onCall: (() => void)[] = [];
  const rig = await hostRig({
    tt: async (_laneId, call) => {
      calls.push(call);
      for (const listener of onCall.splice(0)) listener();
      return handler(call);
    },
    ...(redact === undefined ? {} : { redact }),
  });
  const root = shortRoot();
  roots.push(root);
  const worktree = tempDir("wt");
  fs.writeFileSync(path.join(worktree, "report.txt"), "ok\n");
  fs.symlinkSync("/etc/hosts", path.join(worktree, "escape"));
  const socketPath = path.join(root, "tt.sock");
  const artifactDir = path.join(rig.controlDir, "lanes", LANE_A, "artifacts");
  const server = await TtServer.start(rig.host, {
    socketPath,
    taskId: TASK,
    attemptId: ATTEMPT,
    generation: 2,
    worktree,
    artifactDir,
    maxArtifactBytes: 1024,
    ...(onArtifactComponent === undefined
      ? {}
      : { onArtifactComponent: (depth: number) => onArtifactComponent(worktree, depth) }),
  });
  const ready = nextEvent(rig.endpoint, (event) => event.kind === "connected");
  rig.connect();
  await ready;
  /**
   * Sends each frame once the previous one reached the core, as a real lane's calls arrive: a
   * burst of simultaneous connects would exceed the pre-call connection cap by design.
   */
  const sendEach = async (frames: readonly object[]) => {
    for (const frame of frames) {
      const reached = new Promise<void>((resolve) => onCall.push(resolve));
      void send(socketPath, frame);
      await reached;
    }
  };
  return { rig, server, socketPath, calls, worktree, artifactDir, sendEach };
}

export const refusalAudits = (rig: HostRig) =>
  new Promise<string>((resolve) => {
    const off = rig.endpoint.onEvent((event) => {
      if (event.kind !== "applied" || event.record.dir !== "meta" || event.record.event !== "tt.refused") return;
      off();
      const reason = event.record.detail["reason"];
      resolve(typeof reason === "string" ? reason : "");
    });
  });

export const callId = (n: number): CallId => `call_01JF00000000000000000${String(n).padStart(5, "0")}`;
