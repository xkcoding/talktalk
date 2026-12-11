// The lane's tt.sock server (task 5.1, INV-DISPATCH-009).
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { PROTOCOL_VERSION, type CallId } from "@talktalk/protocol";

import type { TtFrame, TtReply } from "../endpoint/endpoint.ts";
import { ATTEMPT, nextEvent, shortRoot, TASK } from "../testing/core.ts";
import { hostRig, type HostRig } from "../testing/host.ts";
import { LANE_A, tempDir } from "../testing/support.ts";
import { TtServer } from "./server.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

const CALL: CallId = "call_01JF0000000000000000000001";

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

async function rigWithTt(handler: (call: TtFrame) => TtReply = () => ({ ok: true, value: { applied: true } })) {
  const calls: TtFrame[] = [];
  const rig = await hostRig({
    tt: async (_laneId, call) => {
      calls.push(call);
      return handler(call);
    },
  });
  const root = shortRoot();
  roots.push(root);
  const worktree = tempDir("wt");
  fs.writeFileSync(path.join(worktree, "report.txt"), "ok\n");
  fs.symlinkSync("/etc/hosts", path.join(worktree, "escape"));
  const socketPath = path.join(root, "tt.sock");
  const server = await TtServer.start(rig.host, {
    socketPath,
    taskId: TASK,
    attemptId: ATTEMPT,
    generation: 2,
    worktree,
  });
  const ready = nextEvent(rig.endpoint, (event) => event.kind === "connected");
  rig.connect();
  await ready;
  return { rig, server, socketPath, calls };
}

const refusalAudits = (rig: HostRig) =>
  new Promise<string>((resolve) => {
    const off = rig.endpoint.onEvent((event) => {
      if (event.kind !== "applied" || event.record.dir !== "meta" || event.record.event !== "tt.refused") return;
      off();
      const reason = event.record.detail["reason"];
      resolve(typeof reason === "string" ? reason : "");
    });
  });

describe("INV-DISPATCH-009 tt.sock is lane-scoped", () => {
  test.each([
    [
      "a stale generation",
      ttCall("report", { kind: "progress", summary: "x" }, { generation: 1 }),
      "stale_generation",
      "stale_generation",
    ],
    [
      "another attempt",
      ttCall("report", { kind: "progress", summary: "x" }, { attemptId: "attempt_01JF0000000000000000000009" }),
      "lane_mismatch",
      "foreign_attempt",
    ],
    ["an owner command (accept)", ttCall("task.accept", { taskId: TASK }), "not_permitted", "not_permitted"],
    ["an owner command (merge)", ttCall("merge", {}), "not_permitted", "not_permitted"],
    ["an artifact path with ..", ttCall("artifact.add", { path: "../outside.txt" }), "invalid_args", "invalid_args"],
    [
      "an artifact symlink leaving the worktree",
      ttCall("artifact.add", { path: "escape" }),
      "invalid_args",
      "path_outside_worktree",
    ],
  ])(
    "%s is rejected, nothing reaches the core's handler, and the refusal is audited",
    async (_name, frame, code, reason) => {
      const { rig, socketPath, calls } = await rigWithTt();
      const audited = refusalAudits(rig);
      const reply = await send(socketPath, frame);
      expect(reply).toMatchObject({ type: "tt.reply", ok: false, error: { code } });
      expect(await audited).toBe(reason);
      expect(calls).toEqual([]);
      const audit = rig.journal.after(-1).filter((record) => record.dir === "meta" && record.event === "tt.refused");
      expect(audit).toHaveLength(1);
      expect(rig.store.auditTrail("lane", LANE_A).map((row) => [row.to, row.reason, row.decider])).toEqual([
        ["tt_refused", reason, "code:lanes.tt-server"],
      ]);
    },
  );

  test("an artifact inside the worktree is forwarded with the lane's identity", async () => {
    const { socketPath, calls } = await rigWithTt(() => ({
      ok: true,
      value: { artifactId: "artifact_01JF0000000000000000000001" },
    }));
    const reply = await send(socketPath, ttCall("artifact.add", { path: "report.txt" }));
    expect(reply).toMatchObject({ ok: true, value: { artifactId: "artifact_01JF0000000000000000000001" } });
    expect(calls.map((call) => [call.op, call.taskId, call.attemptId, call.generation])).toEqual([
      ["artifact.add", TASK, ATTEMPT, 2],
    ]);
  });

  test("the same call (same client call id) twice is forwarded once and both callers get the same reply", async () => {
    const { socketPath, calls } = await rigWithTt();
    const frame = ttCall("report", { kind: "progress", summary: "half way" });
    const [first, second] = await Promise.all([send(socketPath, frame), send(socketPath, frame)]);
    const third = await send(socketPath, frame);
    expect(calls).toHaveLength(1);
    expect(first).toEqual(second);
    expect(third).toEqual(first);
    expect(first).toMatchObject({ ok: true, value: { applied: true } });
  });

  test("when the attempt is terminal tt.sock is removed and a later call fails", async () => {
    const { rig, socketPath, server } = await rigWithTt();
    expect(rig.endpoint.send(LANE_A, { type: "lane.closeTt" })).toBe(true);
    await rig.endpoint.probe(LANE_A, 1_000); // frames are handled in order: closeTt came first
    await server.closing;
    expect(server.closed).toBe(true);
    expect(fs.existsSync(socketPath)).toBe(false);
    expect(await send(socketPath, ttCall("report", { kind: "progress", summary: "late" }))).toBe("connect_failed");
  });
});
