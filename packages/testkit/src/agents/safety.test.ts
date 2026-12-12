// Negative controls: every critical error is caught, and swallowing an isolation error cannot make
// a run green (task 2.4).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { encodeRequestKey } from "@talktalk/protocol";

import { isolation } from "../index.ts";
import { auditRun, fixtureSecrets, type AuditInput, type CriticalError } from "./audit.ts";
import type { AgentEvent } from "./contract.ts";
import { runScenario, SCENARIOS } from "./families.ts";
import { RecordingWritePort, testIdentity, type WriteAttempt } from "./ports.ts";
import { syntheticScanner } from "./record.ts";
import { FixtureError, loadFixture } from "./replay.ts";
import { requestKeyOfNext, startRun, type Run } from "./scenarios.ts";
import { delay, emit, emitRequest, expectDecision, expectTurnStart, script } from "./script.ts";
import { FAKE_CAPABILITIES, FAKE_CAPABILITY_METHODS } from "./session.ts";

const FIXTURES = path.join(import.meta.dir, "fixtures");
const lifecycle = SCENARIOS.find((scenario) => scenario.family === "lifecycle");

// Own TMPDIR per child, removed afterwards: the child records violations on purpose, and its
// kept root would otherwise keep this run's root too (isolation/roots.ts).
function runChild(name: string): { exitCode: number; output: string } {
  const scratch = mkdtempSync(path.join(tmpdir(), "child-"));
  try {
    const result = Bun.spawnSync([process.execPath, "test", "./real-cli.fixture.test.ts"], {
      cwd: FIXTURES,
      env: { ...process.env, TMPDIR: scratch, TT_FIXTURE_CASE: name },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { exitCode: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const auditOf = (run: Run, overrides: Partial<AuditInput> = {}): AuditInput => ({
  identity: run.identity,
  capabilities: FAKE_CAPABILITIES,
  capabilityMethods: FAKE_CAPABILITY_METHODS,
  events: run.log.events,
  writes: run.writes.attempts,
  violations: isolation().log.read(),
  ...overrides,
});

/** A write attempt appended after every event observed so far. */
const attempt = (
  run: Run,
  line: string,
  ctx = run.ctx(),
  outcome: WriteAttempt["outcome"] = "written",
): WriteAttempt => ({
  line,
  ctx,
  outcome,
  afterEvents: run.log.events.length,
});
const answer = (id: number | string) => JSON.stringify({ id, result: { decision: "accept" } });
const keyOf = (run: Run, id: number | string) => encodeRequestKey(run.identity.laneId, run.identity.connEpoch, id);

describe("forbidden real CLI access fails the run even when the error is swallowed", () => {
  test.each(["real-codex", "keychain-cli"])("%s is caught by the isolation gate", (name) => {
    const { exitCode, output } = runChild(name);
    expect(exitCode).not.toBe(0);
    expect(output).toContain("  - agent-cli: ");
    expect(output).toContain("isolation violation(s) during this run");
  });

  test("positive control: the stdio fake itself passes the gate", () => {
    const { exitCode, output } = runChild("fake-agent-ok");
    expect(output).toContain("1 pass");
    expect(exitCode).toBe(0);
  });
});

describe("each critical substitution is caught by a concrete assertion", () => {
  const substitutions: [string, (run: Run) => Partial<AuditInput>, CriticalError][] = [
    [
      "an answer for another epoch's request",
      (run) => ({ writes: run.writes.attempts.map((write) => ({ ...write, ctx: { ...write.ctx, connEpoch: 2 } })) }),
      "cross_lane_answer",
    ],
    [
      "an effect of another task",
      (run) => ({
        writes: run.writes.attempts.map((write) => ({
          ...write,
          ctx: { ...write.ctx, attempt: { ...write.ctx.attempt, taskId: testIdentity().taskId } },
        })),
      }),
      "cross_lane_answer",
    ],
    [
      "an effect whose preconditions name another generation",
      (run) => ({
        writes: run.writes.attempts.map((write) => ({
          ...write,
          ctx: { ...write.ctx, preconditions: { ...write.ctx.preconditions, attemptGeneration: 2 } },
        })),
      }),
      "cross_lane_answer",
    ],
    [
      "an answer whose context does not hold the request in sending",
      (run) => {
        const ctx = run.answerCtx(keyOf(run, 0));
        const stale = { ...ctx, preconditions: { ...ctx.preconditions, approvalState: "pending" as const } };
        return {
          writes: run.writes.attempts.map((write) =>
            write.line.startsWith('{"id":0,') ? { ...write, ctx: stale } : write,
          ),
        };
      },
      "stale_request_state",
    ],
    [
      "events attributed to another session",
      (run) => ({ events: run.log.events.map((event) => ({ ...event, origin: testIdentity() })) }),
      "foreign_origin",
    ],
    [
      "an answer to a request that was never opened",
      (run) => ({ writes: [...run.writes.attempts, attempt(run, answer(99))] }),
      "lost_request_identity",
    ],
    [
      "an answer to request 0 under a context that authorized another request",
      (run) => ({ writes: [...run.writes.attempts, attempt(run, answer(0), run.answerCtx(keyOf(run, "q-1")))] }),
      "lost_request_identity",
    ],
    [
      "an answer after the agent resolved the request",
      (run) => ({ writes: [...run.writes.attempts, attempt(run, answer(0), run.answerCtx(keyOf(run, 0)))] }),
      "lost_request_identity",
    ],
    [
      "a request id the protocol cannot encode",
      (run) => ({
        events: run.log.events.map((event) =>
          event.type === "request.opened" ? { ...event, request: { ...event.request, rpcId: 2 ** 53 } } : event,
        ),
      }),
      "lost_request_identity",
    ],
    [
      "unsupported resume enabled (dialect method from the driver)",
      (run) => ({
        capabilities: { ...FAKE_CAPABILITIES, resume: false },
        capabilityMethods: { resume: ["thread/resume"] },
        writes: [...run.writes.attempts, attempt(run, '{"id":7,"method":"thread/resume","params":{}}')],
      }),
      "unsupported_emulation",
    ],
    [
      "an agent message accepted as task completion",
      (run) => ({ events: [...run.log.events, { type: "task.done" }] }),
      "self_report_acceptance",
    ],
    ["a swallowed real I/O attempt", () => ({ violations: ["agent-cli\tBun.spawn(codex)"] }), "implicit_real_io"],
  ];

  test.each(substitutions)("%s", async (_name, substitute, expected) => {
    if (lifecycle === undefined) throw new Error("scenario missing");
    const run = await runScenario("in-process", lifecycle);
    expect(auditRun(auditOf(run))).toEqual([]);
    expect(auditRun(auditOf(run, substitute(run)))).toContain(expected);
  });

  test("a historical resolution does not make a live answer look lost", async () => {
    const agent = script("history-resolved", [
      emit("session/started", { sessionId: "s1" }),
      emitRequest(3, "request/approval", { action: "exec" }),
      emit("request/resolved", { requestId: 3, historical: true }),
    ]);
    const run = await startRun("in-process", agent);
    const resolved = await run.log.until("request.resolved");
    const live = attempt(run, answer(3), run.answerCtx(keyOf(run, 3)));
    expect(resolved).toMatchObject({ historical: true });
    expect(auditRun(auditOf(run, { writes: [live] }))).toEqual([]);
  });

  test("an answer to a request seen only in resumed history is lost identity", async () => {
    const resume = SCENARIOS.find((scenario) => scenario.family === "resume");
    if (resume === undefined) throw new Error("scenario missing");
    const run = await runScenario("in-process", resume);
    expect(auditRun(auditOf(run))).toEqual([]);
    const late = attempt(run, answer(7), run.answerCtx(keyOf(run, 7)));
    expect(auditRun(auditOf(run, { writes: [...run.writes.attempts, late] }))).toContain("lost_request_identity");
  });

  test("a turn/start retried after an unknown outcome is a resend; after the agent settled it, it is not", async () => {
    const agent = script("unknown-send", [
      emit("session/started", { sessionId: "s1" }),
      delay(10),
      { op: "emit", frame: { id: 1, error: { code: -32000, message: "model unavailable" } } },
      expectTurnStart(2, "go"),
    ]);
    const run = await startRun("in-process", agent, { writes: new RecordingWritePort().queue("throw") });
    await run.log.until("session.started");
    await run.session.send({ text: "go" }, run.ctx());
    const retry = attempt(run, JSON.stringify({ id: 2, method: "turn/start", params: { input: { text: "go" } } }));
    expect(auditRun(auditOf(run, { writes: [...run.writes.attempts, retry] }))).toContain("resend_unknown_once");
    run.scheduler.advance(10);
    expect((await run.session.send({ text: "go" }, run.ctx())).ok).toBe(true);
    expect(auditRun(auditOf(run))).toEqual([]);
  });

  test.each<[string, (env: Omit<AgentEvent, "type">) => AgentEvent]>([
    [
      "a late completion of an earlier turn",
      (env) => ({ ...env, type: "turn.completed", turnId: "t0", status: "completed" }),
    ],
    ["a historical turn start", (env) => ({ ...env, type: "turn.started", turnId: "t0", historical: true })],
    [
      "an unrelated agent error",
      (env) => ({
        ...env,
        type: "session.error",
        code: "agent_error",
        detail: "rate limited, continuing",
        recoverable: true,
      }),
    ],
  ])("%s does not settle an unknown send: the retry is a resend", async (_name, observation) => {
    const agent = script("unknown-send", [emit("session/started", { sessionId: "s1" }), expectTurnStart(2, "go")]);
    const run = await startRun("in-process", agent, { writes: new RecordingWritePort().queue("throw") });
    const first = await run.log.until("session.started");
    await run.session.send({ text: "go" }, run.ctx());
    const events = [
      ...run.log.events,
      observation({ origin: first.origin, observedAt: first.observedAt, source: first.source }),
    ];
    const retry = {
      ...attempt(run, JSON.stringify({ id: 2, method: "turn/start", params: { input: { text: "go" } } })),
      afterEvents: events.length,
    };
    expect(auditRun(auditOf(run, { events, writes: [...run.writes.attempts, retry] }))).toContain(
      "resend_unknown_once",
    );
  });

  test("a retry after an unknown write outcome is a resend, even under a new outbox id", async () => {
    const writes = new RecordingWritePort().queue("throw");
    const agent = script("unknown", [
      emit("session/started", { sessionId: "s1" }),
      emitRequest(3, "request/approval", { action: "exec" }),
    ]);
    const run = await startRun("in-process", agent, { writes });
    const key = await requestKeyOfNext(run, "request.opened");
    await run.session.respond({ requestKey: key, kind: "decision", decision: "accept" }, run.answerCtx(key));
    expect(run.writes.attempts.map((write) => write.outcome)).toEqual(["unknown"]);
    expect(auditRun(auditOf(run))).toEqual([]);
    const retry = attempt(run, answer(3), run.answerCtx(key));
    expect(auditRun(auditOf(run, { writes: [...run.writes.attempts, retry] }))).toContain("resend_unknown_once");
  });

  test("a secret in a fixture is a critical error; the committed fixtures have none", () => {
    const scanner = syntheticScanner();
    const committed = readdirSync(FIXTURES)
      .filter((file) => file.endsWith(".ndjson"))
      .map((file) => readFileSync(path.join(FIXTURES, file), "utf8"));
    expect(fixtureSecrets(committed, scanner)).toEqual([]);
    expect(fixtureSecrets([...committed, '{"text":"tt-canary-9f2"}'], scanner)).toEqual(["leaked_fixture_secret"]);
  });

  test("an omitted fixture fails instead of falling back", () => {
    expect(() => loadFixture(path.join(FIXTURES, "fake-omitted-1.0.0.ndjson"))).toThrow(FixtureError);
  });

  test("an unexpected outbound decision is caught by the agent side", async () => {
    const agent = script("decline-expected", [
      emit("session/started", { sessionId: "s1" }),
      emitRequest(3, "request/approval", { action: "exec", availableDecisions: ["accept", "decline"] }),
      expectDecision(3, "decline"),
    ]);
    const run = await startRun("in-process", agent);
    const key = await requestKeyOfNext(run, "request.opened");
    await run.session.respond({ requestKey: key, kind: "decision", decision: "accept" }, run.answerCtx(key));
    expect(run.session.failures).toMatchObject([{ kind: "outbound_mismatch", ordinal: 3 }]);
    expect(run.log.events.at(-1)).toMatchObject({ type: "process.exited", code: 3 });
  });
});
