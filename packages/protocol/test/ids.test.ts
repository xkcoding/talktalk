import { describe, expect, test } from "bun:test";

import * as fc from "fast-check";

import {
  dedupeKey,
  encodeRequestKey,
  encodeUlid,
  isIdOf,
  isTimestamp,
  newId,
  normalizeQuestion,
  notificationKey,
  parseRequestKey,
  prObservationKey,
  s,
  toTimestamp,
} from "../src/index.ts";

const LANE = "lane_01JF3Q5Z8X9T2W4V6R7S8M0N1P";
const TASK = "task_01JF3Q5Z8X9T2W4V6R7S8M0N1P";
const ATTEMPT = "attempt_01JF3Q5Z8X9T2W4V6R7S8M0N1P";
const SHA = "a".repeat(40);

test("wrong prefix is rejected for the field", () => {
  expect(isIdOf("task", LANE)).toBe(false);
  expect(s.object({ taskId: s.id("task") }).decode({ taskId: LANE })).toMatchObject({ ok: false, path: "taskId" });
  expect(isIdOf("task", TASK)).toBe(true);
});

test.each([
  ["lowercase body", "task_01jf3q5z8x9t2w4v6r7s8m0n1p"],
  ["excluded letter I", "task_01JF3Q5Z8X9T2W4V6R7S8M0NIP"],
  ["short", "task_01JF3Q5Z8X9T2W4V6R7S8M0N1"],
  ["no separator", "task01JF3Q5Z8X9T2W4V6R7S8M0N1P"],
])("malformed id: %s", (_name, id) => {
  expect(isIdOf("task", id)).toBe(false);
});

test("newId uses the injected id source and refuses a bad body", () => {
  expect(newId("cmd", { next: () => "01JF3Q5Z8X9T2W4V6R7S8M0N1P" })).toBe("cmd_01JF3Q5Z8X9T2W4V6R7S8M0N1P");
  expect(() => newId("cmd", { next: () => "nope" })).toThrow(TypeError);
});

test("encodeUlid is time-ordered and Crockford base32", () => {
  const zero = new Uint8Array(10);
  expect(encodeUlid(0, zero)).toBe("0".repeat(26));
  expect(encodeUlid(2 ** 48 - 1, new Uint8Array(10).fill(255))).toBe("7ZZZZZZZZZZZZZZZZZZZZZZZZZ");
  expect(encodeUlid(1, zero) < encodeUlid(2, zero)).toBe(true);
  expect(() => encodeUlid(0, new Uint8Array(9))).toThrow(RangeError);
});

describe("request key", () => {
  test("numeric and string JSON-RPC ids", () => {
    expect(encodeRequestKey(LANE, 1, 41)).toBe(`${LANE}/1/n41`);
    expect(encodeRequestKey(LANE, 1, "a/b")).toBe(`${LANE}/1/sYS9i`);
  });

  test("round-trips any numeric or string id; distinct ids give distinct keys", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.maxSafeInteger(), fc.string({ unit: "grapheme" })),
        fc.integer({ min: 1, max: 1000 }),
        (rpcId, epoch) => {
          const key = encodeRequestKey(LANE, epoch, rpcId);
          expect(parseRequestKey(key)).toEqual({ laneId: LANE, connEpoch: epoch, rpcId });
          expect(key.split("/")).toHaveLength(3);
        },
      ),
      { seed: 7, numRuns: 300 },
    );
    expect(encodeRequestKey(LANE, 1, 1)).not.toBe(encodeRequestKey(LANE, 1, "1"));
  });

  test.each([
    `${LANE}/0/n1`,
    `${LANE}/1/x1`,
    `${LANE}/1/n01`,
    `task_01JF3Q5Z8X9T2W4V6R7S8M0N1P/1/n1`,
    `${LANE}/1/s***`,
  ])("rejects %s", (key) => {
    expect(parseRequestKey(key)).toBeUndefined();
  });
});

test("timestamps are RFC 3339 UTC with milliseconds", () => {
  expect(isTimestamp("2026-12-10T09:04:00.000Z")).toBe(true);
  expect(isTimestamp("2026-12-10T09:04:00Z")).toBe(false);
  expect(isTimestamp("2026-12-10T09:04:00.000+08:00")).toBe(false);
  expect(toTimestamp(0)).toBe("1970-01-01T00:00:00.000Z");
});

test("dedupe, notification and pull-request observation keys", () => {
  const digest = "0".repeat(64);
  expect(dedupeKey.approval(`${LANE}/1/n41`)).toBe(`approval:${LANE}/1/n41`);
  expect(dedupeKey.question(ATTEMPT, digest)).toBe(`question:${ATTEMPT}:${digest}`);
  expect(() => dedupeKey.question(ATTEMPT, "ABC")).toThrow(TypeError);
  expect(dedupeKey.review(TASK, SHA)).toBe(`review:${TASK}:${SHA}`);
  expect(dedupeKey.merge(TASK, 12)).toBe(`merge:${TASK}:12`);
  expect(dedupeKey.unknown(TASK, 2, "lane_host_lost")).toBe(`unknown:${TASK}:2:lane_host_lost`);
  expect(dedupeKey.credential("cred_01JF3Q5Z8X9T2W4V6R7S8M0N1P")).toBe("credential:cred_01JF3Q5Z8X9T2W4V6R7S8M0N1P");
  expect(notificationKey("task", TASK, "done", "2026-12-10T09:04:00.000Z")).toBe(
    `notify:task:${TASK}:done:2026-12-10T09:04:00.000Z`,
  );
  expect(prObservationKey(TASK, 12, "open", "pending", null)).toBe(`pr:${TASK}:12:open:pending:-`);
  expect(prObservationKey(TASK, 12, "open", "green", null)).not.toBe(
    prObservationKey(TASK, 12, "open", "pending", null),
  );
  expect(prObservationKey(TASK, 12, "merged", "green", SHA)).toBe(`pr:${TASK}:12:merged:green:${SHA}`);
  expect(normalizeQuestion("  Use　the  \n old one? ")).toBe("Use the old one?");
});
