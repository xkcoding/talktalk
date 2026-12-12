// The tt client (task 5.2): argument parsing, the call over the lane's tt.sock, exit codes.
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { drive, fakePorts } from "../kernel/fakes.ts";
import type { TtFrame, TtReply } from "../lanes/endpoint/endpoint.ts";
import { ATTEMPT, nextEvent, shortRoot, TASK } from "../lanes/testing/core.ts";
import { hostRig } from "../lanes/testing/host.ts";
import { tempDir } from "../lanes/testing/support.ts";
import { TtServer } from "../lanes/tt-server/server.ts";
import { ASK_DEFAULT_MS, parseTtArgs, type TtCommand } from "./args.ts";
import { EXIT, ttMain } from "./main.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

describe("tt arguments", () => {
  test.each<[string[], TtCommand]>([
    [
      ["report", "progress", "--summary", "tests green"],
      { op: "report", args: { kind: "progress", summary: "tests green" } },
    ],
    [
      ["ask", "Use", "SQLite?", "--option", "yes", "--option", "no=Not now"],
      {
        op: "ask",
        args: {
          question: "Use SQLite?",
          options: [
            { id: "yes", label: "yes" },
            { id: "no", label: "Not now" },
          ],
          timeoutMs: ASK_DEFAULT_MS,
        },
      },
    ],
    [["ask", "Ready?", "--timeout", "5"], { op: "ask", args: { question: "Ready?", timeoutMs: 5000 } }],
    [
      ["artifact", "add", "out/report.txt", "--kind", "report"],
      { op: "artifact.add", args: { path: "out/report.txt", kind: "report" } },
    ],
  ])("%j", (argv, expected) => {
    expect(parseTtArgs(argv)).toEqual(expected);
  });

  test.each([
    [["report", "done", "--summary", "x"]],
    [["report", "progress"]],
    [["ask"]],
    [["artifact", "add"]],
    [["accept"]],
    [["ask", "q", "--timeout", "0"]],
  ])("%j is a usage error", (argv) => {
    expect(parseTtArgs(argv)).toHaveProperty("error");
  });
});

async function lane(handler: (call: TtFrame) => Promise<TtReply>) {
  const rig = await hostRig({ tt: async (_laneId, call) => handler(call) });
  const root = shortRoot();
  roots.push(root);
  const socket = path.join(root, "tt.sock");
  await TtServer.start(rig.host, {
    socketPath: socket,
    taskId: TASK,
    attemptId: ATTEMPT,
    generation: 3,
    worktree: tempDir("wt"),
    artifactDir: tempDir("artifacts"),
  });
  const ready = nextEvent(rig.endpoint, (event) => event.kind === "connected");
  rig.connect();
  await ready;
  return socket;
}

function io(socket: string, generation = "3") {
  const out: string[] = [];
  const err: string[] = [];
  const ports = fakePorts(7);
  return {
    out,
    err,
    ports,
    io: {
      env: { TT_SOCKET: socket, TT_TASK_ID: TASK, TT_ATTEMPT_ID: ATTEMPT, TT_GENERATION: generation },
      stdout: (text: string) => void out.push(text),
      stderr: (text: string) => void err.push(text),
      ids: ports.ids,
      scheduler: ports.scheduler,
    },
  };
}

describe("tt calls", () => {
  test("report succeeds with exit 0 and prints the result", async () => {
    const socket = await lane(async () => ({ ok: true, value: { applied: true } }));
    const run = io(socket);
    expect(await ttMain(["report", "ready", "--summary", "all tasks done"], run.io)).toBe(EXIT.ok);
    expect(run.out).toEqual(['{"applied":true}\n']);
  });

  test("ask prints the owner's answer on stdout", async () => {
    const socket = await lane(async (call) => ({
      ok: true,
      value: { answer: call.op === "ask" ? { optionId: "yes" } : { text: "" } },
    }));
    const run = io(socket);
    expect(await ttMain(["ask", "Proceed?", "--option", "yes", "--option", "no"], run.io)).toBe(EXIT.ok);
    expect(run.out).toEqual(["yes\n"]);
  });

  test("a call for a stale generation is refused with exit 3", async () => {
    const socket = await lane(async () => ({ ok: true, value: { applied: true } }));
    const run = io(socket, "2");
    expect(await ttMain(["report", "progress", "--summary", "x"], run.io)).toBe(EXIT.refused);
    expect(run.err.join("")).toContain("stale_generation");
  });

  test("without a reachable tt.sock the lane is closed: exit 4", async () => {
    const root = shortRoot();
    roots.push(root);
    const run = io(path.join(root, "tt.sock"));
    expect(await ttMain(["report", "progress", "--summary", "x"], run.io)).toBe(EXIT.closed);
    expect(run.err.join("")).toContain("lane closed");
  });

  test("ask without an answer before its timeout exits 5", async () => {
    const socket = await lane(() => new Promise<TtReply>(() => undefined));
    const run = io(socket);
    expect(await drive(run.ports.time, ttMain(["ask", "Still there?", "--timeout", "2"], run.io))).toBe(EXIT.timeout);
    expect(run.out).toEqual([]);
  });

  test("outside a lane (no TT_* environment) tt is a usage error", async () => {
    const run = io("");
    expect(await ttMain(["report", "progress", "--summary", "x"], { ...run.io, env: {} })).toBe(EXIT.usage);
  });
});
