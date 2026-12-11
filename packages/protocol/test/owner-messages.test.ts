import { describe, expect, test } from "bun:test";

import {
  CLIENT_KINDS,
  CLIENT_MODES,
  ClientFrame,
  CoreFrame,
  PROTOCOL_VERSION,
  changeIdentity,
  encodeFrame,
  invalidTopics,
  isCompatible,
  notifyOnlyAllows,
  parseFrame,
  presenceAllowed,
  type ClientFrame as ClientFrameType,
  type Schema,
} from "../src/index.ts";
import { AT, CLIENT_FRAMES, CORE_FRAMES, ROWS, id, invalidFixtures } from "./support/fixtures.ts";

function channelSuite(side: string, schema: Schema<unknown>, fixtures: Readonly<Record<string, unknown>>) {
  describe(`${side} frames`, () => {
    test("the fixture set covers every message type", () => {
      const types = schema.node.kind === "tagged" ? Object.keys(schema.node.variants) : [];
      expect(Object.keys(fixtures).toSorted()).toEqual(types.toSorted());
    });

    test.each(Object.entries(fixtures))("%s round-trips through the wire", (_type, fixture) => {
      expect(parseFrame(schema, encodeFrame(fixture).trimEnd())).toEqual({ ok: true, frame: fixture });
    });

    test.each(Object.entries(fixtures))("%s: each required field missing is rejected", (_type, fixture) => {
      const invalid = invalidFixtures(schema.node, fixture);
      expect(invalid.length).toBeGreaterThan(0);
      for (const [path, frame] of invalid) expect({ path, ok: schema.decode(frame).ok }).toEqual({ path, ok: false });
    });
  });
}

channelSuite("client -> core", ClientFrame, CLIENT_FRAMES);
channelSuite("core -> client", CoreFrame, CORE_FRAMES);

test("protocol version is 1.1 (changed gained op and rowVersion); a different major is incompatible", () => {
  expect(PROTOCOL_VERSION).toEqual({ major: 1, minor: 1 });
  expect(isCompatible({ major: 1, minor: 7 })).toBe(true);
  expect(isCompatible({ major: 2, minor: 0 })).toBe(false);
});

test("hello client kinds and modes", () => {
  expect(CLIENT_KINDS).toEqual(["shell", "notifier", "devtool", "e2e"]);
  expect(CLIENT_MODES).toEqual(["full", "notify-only"]);
  expect(ClientFrame.decode({ ...CLIENT_FRAMES.hello, client: { kind: "browser", version: "1" } }).ok).toBe(false);
  expect(ClientFrame.decode({ ...CLIENT_FRAMES.hello, mode: "partial" }).ok).toBe(false);
  expect(ClientFrame.decode({ ...CLIENT_FRAMES.hello, token: "owner-token" }).ok).toBe(true);
});

test("chunked snapshot: each chunk carries subscriptionId, asOf, seq and chunk", () => {
  for (const index of [0, 1, 2]) {
    expect(CoreFrame.decode({ ...CORE_FRAMES.snapshot, chunk: { index, last: index === 2 } }).ok).toBe(true);
  }
  expect(CoreFrame.decode({ ...CORE_FRAMES.snapshot, chunk: { index: 0 } }).ok).toBe(false);
});

test("changed with row null means the row left the topic", () => {
  expect(CoreFrame.decode({ ...CORE_FRAMES.changed, row: null })).toMatchObject({ ok: true, value: { row: null } });
  expect(CoreFrame.decode({ ...CORE_FRAMES.changed, id: id("step") }).ok).toBe(false);
  const unsafe = encodeFrame(CORE_FRAMES.changed).replace('"seq":41', '"seq":9007199254740993');
  expect(parseFrame(CoreFrame, unsafe)).toMatchObject({ ok: false, error: { code: "malformed_frame" } });
});

test.each([
  ["update with its row version", { op: "update", rowVersion: 3 }, true],
  ["delete without a row", { op: "delete", rowVersion: 3, row: null }, true],
  ["delete with a row", { op: "delete", rowVersion: 3 }, false],
  ["insert without a row", { op: "insert", rowVersion: 1, row: null }, false],
  ["a row version other than the row's", { op: "update", rowVersion: 4 }, false],
  ["an unknown op", { op: "upsert", rowVersion: 3 }, false],
])("changed with %s decodes only when op and rowVersion agree with row", (_name, extra, ok) => {
  expect(CoreFrame.decode({ ...CORE_FRAMES.changed, ...extra }).ok).toBe(ok);
});

function identity(extra: Record<string, unknown>): string {
  const decoded = CoreFrame.decode({ ...CORE_FRAMES.changed, ...extra });
  if (!decoded.ok || decoded.value.type !== "changed") throw new Error("fixture does not decode");
  return changeIdentity(decoded.value);
}

test("change identity is (seq, entity, id, rowVersion, op), derived from the row for a 1.0 frame", () => {
  expect(identity({ op: "update", rowVersion: 3 })).toBe(identity({}));
  expect(identity({ row: null, op: "delete", rowVersion: 3 })).not.toBe(identity({}));
  expect(identity({ seq: 42 })).not.toBe(identity({}));
});

test("a result is ok with a receipt or not ok with an error", () => {
  const failed = { type: "result", commandId: id("cmd"), ok: false, error: CORE_FRAMES.error.error };
  expect(CoreFrame.decode(failed).ok).toBe(true);
  expect(CoreFrame.decode({ ...failed, ok: true }).ok).toBe(false);
  expect(CoreFrame.decode({ ...CORE_FRAMES.result, error: CORE_FRAMES.error.error }).ok).toBe(false);
});

test("a newer-minor field is ignored", () => {
  const changed = { ...CORE_FRAMES.changed, row: { ...ROWS.task, foo: "bar" } };
  const decoded: unknown = CoreFrame.decode(changed);
  expect(decoded).toEqual({ ok: true, value: CORE_FRAMES.changed });
});

describe("notify-only connections", () => {
  const frames: [string, ClientFrameType, boolean][] = [
    ["subscribe to attention", { ...CLIENT_FRAMES.subscribe, topics: ["attention"] }, true],
    ["subscribe to tasks", { ...CLIENT_FRAMES.subscribe, topics: ["attention", "tasks"] }, false],
    ["unsubscribe", CLIENT_FRAMES.unsubscribe, true],
    ["ping", CLIENT_FRAMES.ping, true],
    ["command", CLIENT_FRAMES.command, false],
    ["presence", CLIENT_FRAMES.presence, false],
  ];
  test.each(frames)("%s -> %p", (_name, frame, allowed) => {
    expect(notifyOnlyAllows(frame)).toBe(allowed);
  });
});

test.each([
  ["shell", "full", true],
  ["shell", "notify-only", false],
  ["devtool", "full", false],
  ["e2e", "full", false],
  ["notifier", "notify-only", false],
] as const)("presence from %s/%s -> %p", (kind, mode, allowed) => {
  expect(presenceAllowed({ kind, mode })).toBe(allowed);
});

test("unknown topics are reported for a non-fatal invalid_args", () => {
  expect(invalidTopics(["tasks", "jobs", `evidence:${id("task")}`, "steps:lane_x"])).toEqual(["jobs", "steps:lane_x"]);
  expect(AT.endsWith("Z")).toBe(true);
});
