// tt ask answer delivery: delivered to the waiting call, or no waiter and kept (task 5.3).
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { PROTOCOL_VERSION, type CallId } from "@talktalk/protocol";

import type { TtFrame } from "../endpoint/endpoint.ts";
import { ATTEMPT, nextEvent, shortRoot, TASK } from "../testing/core.ts";
import { hostRig } from "../testing/host.ts";
import { LANE_A, tempDir } from "../testing/support.ts";
import { TtServer } from "./server.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

const CALL: CallId = "call_01JF00000000000000000000A1";
const ask = {
  type: "tt.call",
  protocolVersion: PROTOCOL_VERSION,
  callId: CALL,
  taskId: TASK,
  attemptId: ATTEMPT,
  generation: 1,
  op: "ask",
  args: { question: "Ship it?", options: [{ id: "yes", label: "Yes" }] },
};
const ANSWER = { ok: true, value: { answer: { optionId: "yes" } } } as const;

/** An open `tt ask` connection: its reply (if any) and a way to hang up like a timed-out caller. */
function openCall(socketPath: string) {
  const state: { hangUp: () => void } = { hangUp: () => undefined };
  const reply = new Promise<string>((resolve) => {
    let text = "";
    void Bun.connect({
      unix: socketPath,
      socket: {
        open(socket) {
          state.hangUp = () => socket.end();
          socket.write(`${JSON.stringify(ask)}\n`);
        },
        data: (_socket, chunk) => void (text += Buffer.from(chunk).toString()),
        close: () => resolve(text.trim()),
      },
    });
  });
  return { reply, hangUp: () => state.hangUp() };
}

async function askLane() {
  const forwarded: TtFrame[] = [];
  const asked = { resolve: (_call: TtFrame) => undefined as void };
  const hangUps = { resolve: () => undefined as void };
  const received = new Promise<TtFrame>((resolve) => (asked.resolve = resolve));
  const rig = await hostRig({
    tt: async (_laneId, call) => {
      forwarded.push(call);
      asked.resolve(call);
      return "deferred";
    },
  });
  const root = shortRoot();
  roots.push(root);
  const socketPath = path.join(root, "tt.sock");
  await TtServer.start(rig.host, {
    socketPath,
    taskId: TASK,
    attemptId: ATTEMPT,
    generation: 1,
    worktree: tempDir("wt"),
    artifactDir: tempDir("artifacts"),
    onHangUp: () => hangUps.resolve(),
  });
  const hungUp = new Promise<void>((resolve) => (hangUps.resolve = resolve));
  const ready = nextEvent(rig.endpoint, (event) => event.kind === "connected");
  rig.connect();
  await ready;
  return { rig, socketPath, received, forwarded, hungUp };
}

describe("tt ask delivery", () => {
  test("ask: the owner's answer reaches the waiting call and the core is told it was delivered", async () => {
    const { rig, socketPath, received } = await askLane();
    const call = openCall(socketPath);
    expect((await received).callId).toBe(CALL);
    expect(await rig.endpoint.deliver(LANE_A, CALL, ANSWER)).toBe("delivered");
    expect(JSON.parse(await call.reply)).toEqual({ type: "tt.reply", callId: CALL, ...ANSWER });
  });

  test("ask: an answer after the caller timed out yields no waiter, and is not lost for a repeated ask", async () => {
    const { rig, socketPath, received, forwarded, hungUp } = await askLane();
    const call = openCall(socketPath);
    await received;
    call.hangUp(); // the caller's timeout elapsed and it exited
    expect(await call.reply).toBe("");
    await hungUp; // the lane host saw the caller go
    expect(await rig.endpoint.deliver(LANE_A, CALL, ANSWER)).toBe("no_waiter");
    const again = openCall(socketPath);
    expect(JSON.parse(await again.reply)).toEqual({ type: "tt.reply", callId: CALL, ...ANSWER });
    expect(forwarded).toHaveLength(1);
  });

  test("ask: delivering without a lane host reports no_lane_host", async () => {
    const rig = await hostRig();
    expect(await rig.endpoint.deliver(LANE_A, CALL, ANSWER)).toBe("no_lane_host");
  });
});
