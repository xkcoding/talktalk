// Valid fixtures for every lane-host and `tt` frame and every `tt` op.
import { AT, id } from "./fixtures.ts";

const version = { major: 1, minor: 0 };

export const LANE_HOST_FRAMES = {
  "lane.hello": {
    type: "lane.hello",
    laneId: id("lane"),
    laneToken: "lane-t0ken-value",
    protocolVersion: version,
    hostPid: 4242,
    agentPid: null,
    connEpoch: 2,
    journalHead: 130,
  },
  "lane.journal": { type: "lane.journal", offset: 121, connEpoch: 2, at: AT, line: '{"jsonrpc":"2.0","method":"x"}' },
  "lane.tt": {
    type: "lane.tt",
    callId: id("call"),
    taskId: id("task"),
    attemptId: id("attempt"),
    generation: 1,
    op: "report",
    args: { kind: "progress", summary: "halfway" },
  },
  "lane.writeResult": {
    type: "lane.writeResult",
    outboxId: id("effect"),
    claimEpoch: 3,
    written: false,
    error: { code: "stale_epoch", message: "older claim", retryable: false },
  },
  "lane.exited": { type: "lane.exited", connEpoch: 2, code: null, signal: "SIGTERM", at: AT },
  pong: { type: "pong", nonce: 9 },
} as const;

export const CORE_TO_LANE_FRAMES = {
  "lane.welcome": { type: "lane.welcome", coreVersion: "0.1.0", protocolVersion: version, ackedOffset: 120 },
  "lane.ack": { type: "lane.ack", offset: 121 },
  "lane.write": { type: "lane.write", outboxId: id("effect"), claimEpoch: 3, line: '{"jsonrpc":"2.0","id":41}' },
  "lane.ttReply": { type: "lane.ttReply", callId: id("call"), ok: true, value: { applied: true } },
  "lane.closeTt": { type: "lane.closeTt" },
  "lane.stop": { type: "lane.stop", reason: "task_ended" },
  ping: { type: "ping", nonce: 9 },
} as const;

export const TT_FRAMES = {
  "tt.call": {
    type: "tt.call",
    protocolVersion: version,
    callId: id("call"),
    taskId: id("task"),
    attemptId: id("attempt"),
    generation: 1,
    op: "ask",
    args: { question: "Which branch?", options: [{ id: "main", label: "main" }], timeoutMs: 60_000 },
  },
  "tt.reply": { type: "tt.reply", callId: id("call"), ok: true, value: { answer: { optionId: "main" } } },
} as const;

export const TT_ARGS = {
  report: { kind: "blocked", summary: "need a token" },
  ask: { question: "Which branch?" },
  "artifact.add": { path: "out/report.html", kind: "report" },
} as const;
