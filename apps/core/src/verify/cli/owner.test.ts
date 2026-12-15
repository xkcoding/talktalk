import { expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { ClientFrame, encodeFrame, parseFrame, PROTOCOL_VERSION, FrameDecoder, FRAME_LIMITS } from "@talktalk/protocol";

import { fakePorts } from "../../kernel/fakes.ts";
import { shortRoot } from "../../lanes/testing/core.ts";
import { buildE2E } from "./owner.ts";

const unexpected = async (): Promise<never> => {
  throw Error("unexpected phase");
};

test("owner socket dispatches distinct attempts and cancels only the second, without publication", async () => {
  const control = shortRoot();
  mkdirSync(join(control, "run"), { mode: 0o700 });
  const core = { control, socket: join(control, "run/core.sock"), pid: 42, signal: new AbortController().signal };
  const ports = fakePorts();
  const { ids, clock } = ports;
  let cancelled: unknown;
  const dispatched: string[] = [];
  const calls: string[] = [];
  const server = Bun.listen({
    unix: core.socket,
    socket: {
      data(socket, chunk) {
        for (const event of new FrameDecoder(FRAME_LIMITS.owner).push(chunk)) {
          if (event.kind !== "line") throw Error("invalid request");
          const f = parseFrame(ClientFrame, event.line);
          if (!f.ok) throw Error("invalid frame");
          const frame = f.frame;
          if (frame.type === "hello")
            socket.write(
              encodeFrame({
                type: "welcome",
                protocolVersion: PROTOCOL_VERSION,
                bootId: ids.id("boot"),
                serverTime: clock.now(),
                coreVersion: "1",
              }),
            );
          if (frame.type === "command") {
            calls.push(frame.name);
            const value =
              frame.name === "task.dispatch" ? { taskId: ids.id("task"), attemptId: ids.id("attempt") } : {};
            if (value.taskId) dispatched.push(value.taskId);
            if (frame.name === "task.cancel") cancelled = frame.args;
            const { commandId } = frame;
            socket.write(
              encodeFrame({
                type: "result",
                ok: true,
                commandId,
                value,
                receipt: { commandId, seq: 1, duplicate: false, at: clock.now() },
              }),
            );
          }
        }
      },
    },
  });
  try {
    const graph = { modules: [Object.freeze({ name: "production" })] };
    const e2e = buildE2E(
      () => graph,
      () => ({
        prepare: async () => ({ repoId: ids.id("repo"), instanceId: ids.id("agent") }),
        pending: async () => ({
          corePid: 42,
          bootId: "boot",
          host: { pid: 44, start: "h" },
          agent: { pid: 45, start: "a" },
          turn: "one",
          pending: "edit",
          completed: false,
        }),
        cancelled: async () => ({
          barrier: 0,
          head: 1,
          journal: [],
          receipts: [],
          agentExited: false,
          hostExited: false,
          sendable: 0,
          markerAbsent: true,
        }),
        reconnect: unexpected,
        review: unexpected,
        during: unexpected,
      }),
    );
    const { graph: production, steps } = e2e(ports);
    expect(production).toBe(graph);
    expect(graph.modules[0]).not.toHaveProperty("liveLane");
    await steps.hold(core);
    await steps.cancel(core);
    expect(cancelled).toEqual({ taskId: dispatched[1] });
    expect(calls).toEqual(["task.dispatch", "task.dispatch", "task.cancel"]);
  } finally {
    server.stop(true);
    rmSync(control, { recursive: true, force: true });
  }
});
