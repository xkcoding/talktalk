import { expect, test } from "bun:test";

import { eventsBetween, parallelSessions, quantile, repeats, reworkRate } from "../lib/stats.ts";
import { groupRequests, workspaceKey } from "../metrics/misc.ts";

test("parallel sessions count distinct sessions per UTC day", () => {
  const events = [
    { session: "a", ts: "2026-10-20T01:00:00Z" },
    { session: "a", ts: "2026-10-20T02:00:00Z" },
    { session: "b", ts: "2026-10-20T23:59:00Z" },
    { session: "c", ts: "2026-10-21T00:00:00Z" },
  ];
  expect(parallelSessions(events)).toEqual({ activeDays: 2, avgPerDay: 1.5, maxPerDay: 2 });
  expect(parallelSessions([])).toEqual({ activeDays: 0, avgPerDay: 0, maxPerDay: 0 });
});

test("rework counts lanes returned at least once and three or more times", () => {
  const lanes = new Map([
    ["a", 0],
    ["b", 1],
    ["c", 3],
    ["d", 0],
  ]);
  expect(reworkRate(lanes)).toEqual({ lanes: 4, returnedAtLeastOnce: 2, returnedThreeOrMore: 1, rate: 0.5 });
});

test("repeats report repeated keys and the extra occurrences they add", () => {
  expect(repeats(["net", "net", "net", "keychain", "ui", "ui"])).toEqual({
    distinct: 3,
    repeatedKeys: 2,
    extraOccurrences: 3,
  });
});

test("events between two timestamps exclude the start and include the end", () => {
  const ts = ["2026-10-20T01:00:00Z", "2026-10-20T02:00:00Z", "2026-10-20T03:00:00Z"];
  expect(eventsBetween(ts, "2026-10-20T01:00:00Z", "2026-10-20T03:00:00Z")).toBe(2);
  expect(eventsBetween(ts, "2026-10-20T03:00:00Z", "2026-10-20T04:00:00Z")).toBe(0);
});

test("quantiles use the nearest-rank method", () => {
  expect(quantile([5, 1, 3, 2, 4], 0.5)).toBe(3);
  expect(quantile([5, 1, 3, 2, 4], 0.9)).toBe(5);
  expect(quantile([], 0.5)).toBe(0);
});

test("peer reviews in one workspace within 30 minutes form one request", () => {
  const peers = [
    { model: "codex", ts: "2026-11-30T12:27:00Z", workspace: "/r/skills" },
    { model: "agy", ts: "2026-11-30T12:31:00Z", workspace: '["file:///r/skills"]' },
    { model: "omp", ts: "2026-11-30T13:30:00Z", workspace: "/r/skills" },
    { model: "agy", ts: "2026-11-30T12:32:00Z", workspace: '["file:///r/notes"]' },
  ];
  expect(groupRequests(peers).map((group) => group.map((p) => p.model))).toEqual([["codex", "agy"], ["omp"], ["agy"]]);
  expect(workspaceKey('["file:///r/skills"]')).toBe("skills");
});
