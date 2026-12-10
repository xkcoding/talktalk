import { describe, expect, test } from "bun:test";

import {
  COMMAND_NAMES,
  CoreToLaneFrame,
  LaneHostFrame,
  RESERVED_TT_OPS,
  TT_ENV,
  TT_OPS,
  TtFrame,
  decodeTtCall,
  encodeFrame,
  parseFrame,
  ttOpAllowed,
  type Schema,
} from "../src/index.ts";
import { invalidFixtures } from "./support/fixtures.ts";
import { CORE_TO_LANE_FRAMES, LANE_HOST_FRAMES, TT_ARGS, TT_FRAMES } from "./support/lane-fixtures.ts";

function channelSuite(name: string, schema: Schema<unknown>, fixtures: Readonly<Record<string, unknown>>) {
  describe(name, () => {
    test("the fixture set covers every message type", () => {
      const types = schema.node.kind === "tagged" ? Object.keys(schema.node.variants) : [];
      expect(Object.keys(fixtures).toSorted()).toEqual(types.toSorted());
    });
    test.each(Object.entries(fixtures))("%s round-trips; each missing required field is rejected", (_type, fixture) => {
      expect(parseFrame(schema, encodeFrame(fixture).trimEnd())).toEqual({ ok: true, frame: fixture });
      for (const [path, invalid] of invalidFixtures(schema.node, fixture)) {
        expect({ path, ok: schema.decode(invalid).ok }).toEqual({ path, ok: false });
      }
    });
  });
}

channelSuite("lane host -> core", LaneHostFrame, LANE_HOST_FRAMES);
channelSuite("core -> lane host", CoreToLaneFrame, CORE_TO_LANE_FRAMES);
channelSuite("tt", TtFrame, TT_FRAMES);

describe("tt ops", () => {
  test("allowlist and reserved ops", () => {
    expect(Object.keys(TT_OPS)).toEqual(["report", "ask", "artifact.add"]);
    expect(RESERVED_TT_OPS).toEqual(["review.submit", "memory.add"]);
    expect(TT_ENV).toEqual(["TT_SOCKET", "TT_TASK_ID", "TT_ATTEMPT_ID", "TT_GENERATION"]);
  });

  test.each(Object.entries(TT_ARGS))("%s args decode; each missing argument is invalid_args", (op, args) => {
    const decoded: unknown = decodeTtCall(op, args);
    expect(decoded).toEqual({ ok: true, call: { op, args } });
    if (!ttOpAllowed(op)) throw new Error(`fixture for unknown op ${op}`);
    for (const [path, invalid] of invalidFixtures(TT_OPS[op].args.node, args)) {
      const result = decodeTtCall(op, invalid);
      expect({ path, code: result.ok ? "ok" : result.error.code }).toEqual({ path, code: "invalid_args" });
    }
  });

  test("every owner command name and every reserved op is not_permitted", () => {
    for (const op of [...COMMAND_NAMES, ...RESERVED_TT_OPS, "task.merge", ""]) {
      expect(ttOpAllowed(op)).toBe(false);
      const result = decodeTtCall(op, {});
      expect({ op, code: result.ok ? "ok" : result.error.code }).toEqual({ op, code: "not_permitted" });
    }
  });

  test.each([
    ["/etc/passwd", "path_outside_worktree"],
    ["../outside", "path_outside_worktree"],
    ["a/../../b", "path_outside_worktree"],
    ["a\0b", undefined],
  ])("artifact path %p is invalid_args", (path, reason) => {
    const result = decodeTtCall("artifact.add", { path });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("invalid_args");
      expect(result.error.details?.["reason"]).toBe(reason);
    }
  });

  test.each([
    ["timeout above a day", { question: "q", timeoutMs: 86_400_001 }],
    ["nine options", { question: "q", options: Array.from({ length: 9 }, (_, i) => ({ id: `o${i}`, label: "x" })) }],
    ["empty question", { question: "" }],
  ])("ask with %s is invalid", (_name, args) => {
    expect(decodeTtCall("ask", args).ok).toBe(false);
  });

  test("report kinds", () => {
    for (const kind of ["progress", "blocked", "ready"])
      expect(decodeTtCall("report", { kind, summary: "s" }).ok).toBe(true);
    expect(decodeTtCall("report", { kind: "done", summary: "s" }).ok).toBe(false);
  });
});

test("a reply is ok without an error, or not ok with one", () => {
  expect(TtFrame.decode({ ...TT_FRAMES["tt.reply"], ok: false }).ok).toBe(false);
  const timedOut = { type: "tt.reply", callId: TT_FRAMES["tt.reply"].callId, ok: false };
  expect(TtFrame.decode({ ...timedOut, error: { code: "timeout", message: "no answer", retryable: true } }).ok).toBe(
    true,
  );
});
