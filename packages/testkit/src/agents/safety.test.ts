// Negative controls: every critical error is caught, and swallowing an isolation error cannot make
// a run green (task 2.4).
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { isolation } from "../index.ts";
import { auditRun, fixtureSecrets, type AuditInput, type CriticalError } from "./audit.ts";
import { syntheticScanner } from "./record.ts";
import { FixtureError, loadFixture } from "./replay.ts";
import { requestKeyOfNext, runScenario, SCENARIOS, startRun, type Run } from "./scenarios.ts";
import { emit, emitRequest, expectDecision, script } from "./script.ts";
import { FAKE_CAPABILITIES } from "./session.ts";

const FIXTURES = path.join(import.meta.dir, "fixtures");
const lifecycle = SCENARIOS.find((scenario) => scenario.family === "lifecycle");

function runChild(name: string): { exitCode: number; output: string } {
  const result = Bun.spawnSync([process.execPath, "test", "./real-cli.fixture.test.ts"], {
    cwd: FIXTURES,
    env: { ...process.env, TT_FIXTURE_CASE: name },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { exitCode: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

const auditOf = (run: Run, overrides: Partial<AuditInput> = {}): AuditInput => ({
  identity: run.identity,
  capabilities: FAKE_CAPABILITIES,
  events: run.log.events,
  writes: run.writes.writes,
  violations: isolation().log.read(),
  ...overrides,
});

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
      (run) => ({ writes: run.writes.writes.map((write) => ({ ...write, ctx: { ...write.ctx, connEpoch: 2 } })) }),
      "cross_lane_answer",
    ],
    [
      "an answer to a request that was never opened",
      (run) => ({
        writes: [...run.writes.writes, { line: '{"id":99,"result":{"decision":"accept"}}', ctx: run.ctx() }],
      }),
      "lost_request_identity",
    ],
    [
      "unsupported resume enabled",
      (run) => ({
        capabilities: { ...FAKE_CAPABILITIES, resume: false },
        writes: [...run.writes.writes, { line: '{"id":7,"method":"session/resume","params":{}}', ctx: run.ctx() }],
      }),
      "unsupported_emulation",
    ],
    [
      "an agent message accepted as task completion",
      (run) => ({ events: [...run.log.events, { type: "task.done" }] }),
      "self_report_acceptance",
    ],
    ["a swallowed real I/O attempt", () => ({ violations: ["agent-cli\tBun.spawn(codex)"] }), "implicit_real_io"],
    [
      "an uncertain send repeated",
      (run) => ({ writes: [...run.writes.writes, ...run.writes.writes.slice(0, 1)] }),
      "resend_unknown_once",
    ],
  ];

  test.each(substitutions)("%s", async (_name, substitute, expected) => {
    if (lifecycle === undefined) throw new Error("scenario missing");
    const run = await runScenario("in-process", lifecycle);
    expect(auditRun(auditOf(run))).toEqual([]);
    expect(auditRun(auditOf(run, substitute(run)))).toContain(expected);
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
