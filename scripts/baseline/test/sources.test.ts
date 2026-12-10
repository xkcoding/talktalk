import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { asObject, loadConfig, parseJsonl, windowOf, type Window } from "../lib/io.ts";
import { codexLanes } from "../lib/mined.ts";
import { renderSummary, valueAt } from "../report.ts";
import { agyTimestamp, laneFromCwd, parseHerdrLog, summarizePiLike } from "../sources/agents.ts";
import { originOf, userText } from "../sources/claude.ts";
import { composerTurns, loadHistory, threadKind } from "../sources/codex.ts";
import { missedCycles, parseDigestMemory, parseSchedule, weeklyDueDates } from "../sources/digest.ts";
import { summarizeTasks } from "../sources/repos.ts";

const FIXTURES = path.join(import.meta.dir, "..", "fixtures");
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), "utf8");
const WINDOW: Window = { startMs: Date.parse("2026-10-10T00:00:00Z"), endMs: Date.parse("2026-12-10T00:00:00Z") };

test("Claude records: owner text, scheduled polls and notifications are told apart", () => {
  const { rows, malformed } = parseJsonl(fixture("claude-session.jsonl"));
  const seen = rows.map(asObject).flatMap((record) => {
    const text = record === undefined ? undefined : userText(record);
    return record === undefined || text === undefined ? [] : [[originOf(record), text.kind, text.text]];
  });
  expect(malformed).toBe(1);
  expect(seen).toEqual([
    ["human", "text", "进度怎么样了？"],
    ["scheduled", "cmd", "/dispatch:codex status"],
    ["human", "text", "outside the window"],
  ]);
});

test("Codex history: lanes, their messages and return counts", () => {
  const lanes = codexLanes(loadHistory(path.join(FIXTURES, "codex-history.jsonl"), WINDOW));
  expect(lanes.map((l) => [l.id, l.change, l.verificationFailures, l.messages.map((m) => m.kind)])).toEqual([
    ["lane-a", "add-login", 2, ["dispatch", "verificationFailed", "laneQuestionAnswer", "verificationFailed"]],
    ["lane-b", "add-logout", 0, ["dispatch", "coordinatorNote"]],
  ]);
});

test("Codex Desktop: only composer turns count, system preambles are skipped", () => {
  expect(composerTurns(parseJsonl(fixture("codex-rollout.jsonl")).rows, WINDOW)).toEqual([
    { ts: "2026-11-01T00:00:01.000Z", text: "查一下代理出口" },
  ]);
  expect(threadKind({ source: "vscode", thread_source: "automation", originator: "Codex Desktop" })).toBe("automation");
  expect(threadKind({ source: '{"subagent":{"other":"guardian"}}', thread_source: null, originator: null })).toBe(
    "guardian",
  );
});

test("omp/pi lane sessions: change, cwd and verification failures", () => {
  const session = summarizePiLike("omp", "s1", parseJsonl(fixture("omp-lane.jsonl")).rows, (cwd) =>
    cwd.includes("/tmp/"),
  );
  expect([session.laneChange, session.cwd, session.probe, session.verificationFailures]).toEqual([
    "dsh-spike",
    "/work/demo.lanes/dsh-spike",
    false,
    1,
  ]);
  expect(laneFromCwd("/r/app.lanes/add-x")).toBe("add-x");
  expect(agyTimestamp("2026-11-27 09:33:40.779516+00:00")).toBe("2026-11-27T09:33:40.779Z");
  expect(agyTimestamp("0001-01-01 00:00:00+00:00")).toBe("0001-01-01T00:00:00.000Z");
});

test("herdr: completed API calls in the window only", () => {
  expect(parseHerdrLog(fixture("herdr-server.log"), WINDOW).map((e) => [e.method, e.outcome])).toEqual([
    ["worktree.create", "ok"],
    ["agent.prompt", "error"],
  ]);
});

test("OpenSpec tasks: verification class, checked count, human step", () => {
  expect(summarizeTasks(fixture("tasks.md"))).toEqual({
    tasks: { total: 4, checked: 3, executable: 2, prose: 1, none: 1 },
    needsHuman: true,
  });
});

test("digest: schedule fields, per-section flags, due dates and missed cycles", () => {
  expect(parseSchedule(fixture("automation.toml"))).toEqual({
    kind: "cron",
    status: "ACTIVE",
    rrule: "DTSTART:20261120T010000Z | RRULE:FREQ=WEEKLY;BYDAY=FR",
    executionEnvironment: "local",
    autoArchive: true,
  });
  expect(
    parseDigestMemory(fixture("digest-memory.md")).map((s) => [s.date, s.ownerAsked, s.lateDelivery, s.blockedOnHuman]),
  ).toEqual([
    ["2026-10-16", false, false, false],
    ["2026-10-25", true, false, false],
    ["2026-11-20", true, true, true],
  ]);
  const due = weeklyDueDates("2026-10-10T00:00:00Z", "2026-10-31T00:00:00Z");
  expect(due).toEqual(["2026-10-16", "2026-10-23", "2026-10-30"]);
  expect(missedCycles(due, ["2026-10-16T01:24:00Z", "2026-10-29T18:00:00Z"])).toEqual(["2026-10-23"]);
});

test("config.json validates and the summary reads dotted fields", () => {
  const config = loadConfig();
  expect(windowOf(config).endMs - windowOf(config).startMs).toBe(61 * 86_400_000);
  expect(valueAt({ a: { b: 3 } }, "a.b")).toBe(3);
  expect(renderSummary({ openspec: { changes: 7 } })).toContain("| OpenSpec changes | 133 | 7 |");
});
