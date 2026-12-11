// The lane's tt.sock server (task 5.1, INV-DISPATCH-009).
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isPlainObject, PROTOCOL_VERSION, type CallId } from "@talktalk/protocol";

import { drive } from "../../kernel/fakes.ts";
import type { TtFrame, TtReply } from "../endpoint/endpoint.ts";
import { lineRedactor } from "../host/redact.ts";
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

async function rigWithTt(
  handler: (call: TtFrame) => TtReply | "deferred" = () => ({ ok: true, value: { applied: true } }),
  redact?: (line: string) => string,
  onArtifactComponent?: (worktree: string, depth: number) => void,
) {
  const calls: TtFrame[] = [];
  const rig = await hostRig({
    tt: async (_laneId, call) => {
      calls.push(call);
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
  return { rig, server, socketPath, calls, worktree, artifactDir };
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

describe("INV-LANE-004 tt calls are redacted before they are journaled or forwarded", () => {
  // Fabricated at run time; short enough (<= 64 characters) to be a schema-valid op.
  const INJECTED = ["fake", "tt", crypto.randomUUID()].join("-");
  const redact = lineRedactor({ TT_FAKE_SECRET: INJECTED });

  test("an unknown op that is an injected secret is refused without echoing it anywhere", async () => {
    const { rig, socketPath, calls } = await rigWithTt(undefined, redact);
    const audited = refusalAudits(rig);
    const reply = await send(socketPath, ttCall(INJECTED, {}));
    expect(reply).toMatchObject({ ok: false, error: { code: "not_permitted" } });
    await audited;
    expect(JSON.stringify(reply)).not.toContain(INJECTED);
    expect(JSON.stringify(rig.journal.after(-1))).not.toContain(INJECTED);
    expect(JSON.stringify(rig.store.auditTrail("lane", LANE_A))).not.toContain(INJECTED);
    expect(calls).toEqual([]);
  });

  test("report and ask arguments carrying an injected secret reach the core redacted", async () => {
    const { socketPath, calls } = await rigWithTt(undefined, redact);
    await send(socketPath, ttCall("report", { kind: "progress", summary: `token is ${INJECTED}` }));
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toContain(INJECTED);
    expect(calls[0]?.args).toEqual({ kind: "progress", summary: "token is [redacted]" });
  });

  test("a meta record's detail is redacted before the journal", async () => {
    const rig = await hostRig({ redact });
    await rig.host.record({ dir: "meta", event: "process.start_failed", detail: { reason: `bad ${INJECTED}` } });
    expect(JSON.stringify(rig.journal.after(-1))).not.toContain(INJECTED);
  });
});

const callId = (n: number): CallId => `call_01JF00000000000000000${String(n).padStart(5, "0")}`;

describe("tt.sock bounds on the unsandboxed lane host", () => {
  test("at most 64 calls wait unanswered; the next one is answered unavailable and not forwarded", async () => {
    const forwarded: { count: number; at?: { n: number; resolve: () => void } } = { count: 0 };
    const until = (n: number) => new Promise<void>((resolve) => (forwarded.at = { n, resolve }));
    const { socketPath, calls } = await rigWithTt((call) => {
      forwarded.count = calls.length;
      if (forwarded.at !== undefined && calls.length >= forwarded.at.n) forwarded.at.resolve();
      return call.op === "ask" ? "deferred" : { ok: true, value: { applied: true } };
    });
    const sixtyFour = until(64);
    for (let n = 1; n <= 64; n += 1) void send(socketPath, ttCall("ask", { question: `q${n}` }, { callId: callId(n) }));
    await sixtyFour;
    const next = send(socketPath, ttCall("ask", { question: "one too many" }, { callId: callId(65) }));
    const outcome = await Promise.race([next, until(65).then(() => "forwarded" as const)]);
    expect(outcome).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(calls).toHaveLength(64);
  });

  test("a call left unanswered past its bound is answered unavailable and forgotten", async () => {
    const seen: { resolve?: () => void } = {};
    const forwarded = new Promise<void>((resolve) => (seen.resolve = resolve));
    const { rig, socketPath, calls } = await rigWithTt(() => (seen.resolve?.(), "deferred"));
    const pending = send(socketPath, ttCall("report", { kind: "progress", summary: "x" }));
    await forwarded; // the call is waiting before fake time moves
    const reply = await drive(rig.ports.time, pending);
    expect(reply).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(calls).toHaveLength(1);
  });

  test("a connection carries one call: a second call on it closes the connection unforwarded", async () => {
    const { rig, socketPath, calls } = await rigWithTt();
    const two = [
      ttCall("report", { kind: "progress", summary: "a" }),
      ttCall("report", { kind: "progress", summary: "b" }, { callId: callId(2) }),
    ];
    await new Promise<void>((resolve) => {
      void Bun.connect({
        unix: socketPath,
        socket: {
          open: (socket) => void socket.write(two.map((frame) => `${JSON.stringify(frame)}\n`).join("")),
          data: () => undefined,
          close: () => resolve(),
        },
      });
    });
    await rig.endpoint.probe(LANE_A, 1_000); // frames are handled in order: both calls came first
    expect(calls.map((call) => call.callId)).toEqual([CALL]);
  });
});

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe("artifact.add hands the core an immutable snapshot, never a mutable path", () => {
  test("the forwarded call names a content snapshot in the control dir that later lane writes do not change", async () => {
    const { socketPath, calls, worktree, artifactDir } = await rigWithTt(() => ({
      ok: true,
      value: { artifactId: "artifact_01JF0000000000000000000001" },
    }));
    await send(socketPath, ttCall("artifact.add", { path: "report.txt", kind: "report" }));
    const digest = sha256("ok\n");
    expect(calls[0]?.args).toEqual({
      path: "report.txt",
      kind: "report",
      snapshot: { file: path.join(artifactDir, digest), sha256: digest, bytes: 3 },
    });
    fs.writeFileSync(path.join(worktree, "report.txt"), "swapped after the call\n");
    fs.rmSync(path.join(worktree, "report.txt"));
    fs.symlinkSync("/etc/hosts", path.join(worktree, "report.txt"));
    expect(fs.readFileSync(path.join(artifactDir, digest), "utf8")).toBe("ok\n");
  });

  test.each([
    ["a hard link to a file outside the worktree", "linked", "not_single_link"],
    ["a directory", "subdir", "not_regular_file"],
    ["a file over the size cap", "big.bin", "too_large"],
  ])("%s is refused and nothing is forwarded", async (_name, file, reason) => {
    const { rig, socketPath, calls, worktree } = await rigWithTt();
    const outside = path.join(tempDir("outside"), "secret.txt");
    fs.writeFileSync(outside, "outside the worktree\n");
    fs.linkSync(outside, path.join(worktree, "linked"));
    fs.mkdirSync(path.join(worktree, "subdir"));
    fs.writeFileSync(path.join(worktree, "big.bin"), Buffer.alloc(2048));
    const audited = refusalAudits(rig);
    const reply = await send(socketPath, ttCall("artifact.add", { path: file }));
    expect(reply).toMatchObject({ ok: false, error: { code: "invalid_args" } });
    expect(await audited).toBe(reason);
    expect(calls).toEqual([]);
  });
});

describe("artifact.add walks the worktree by descriptor, refusing a symlink in any component", () => {
  test("a file reached through a symlinked directory, even one inside the worktree, is refused", async () => {
    const { rig, socketPath, calls, worktree } = await rigWithTt();
    fs.mkdirSync(path.join(worktree, "real"));
    fs.writeFileSync(path.join(worktree, "real", "note.txt"), "inside\n");
    fs.symlinkSync(path.join(worktree, "real"), path.join(worktree, "link"));
    const audited = refusalAudits(rig);
    const reply = await send(socketPath, ttCall("artifact.add", { path: "link/note.txt" }));
    expect(reply).toMatchObject({ ok: false, error: { code: "invalid_args" } });
    expect(await audited).toBe("path_outside_worktree");
    expect(calls).toEqual([]);
  });

  test("swapping an ancestor for a symlink to an outside directory mid-walk never yields outside bytes", async () => {
    const outside = tempDir("outside");
    fs.writeFileSync(path.join(outside, "secret.txt"), "outside credential\n");
    const swap = (worktree: string, depth: number) => {
      if (depth !== 1) return; // after `switch/` was opened, before `secret.txt` is
      fs.renameSync(path.join(worktree, "switch"), path.join(worktree, "switch-old"));
      fs.symlinkSync(outside, path.join(worktree, "switch"));
    };
    const { socketPath, calls, worktree, artifactDir } = await rigWithTt(
      () => ({ ok: true, value: { artifactId: "artifact_01JF0000000000000000000001" } }),
      undefined,
      swap,
    );
    fs.mkdirSync(path.join(worktree, "switch"));
    fs.writeFileSync(path.join(worktree, "switch", "secret.txt"), "inside\n");
    await send(socketPath, ttCall("artifact.add", { path: "switch/secret.txt" }));
    const forwarded = calls[0]?.args;
    const snapshot = isPlainObject(forwarded) ? forwarded["snapshot"] : undefined;
    const file = isPlainObject(snapshot) ? String(snapshot["file"]) : "";
    expect(file.startsWith(artifactDir)).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe("inside\n");
  });
});
