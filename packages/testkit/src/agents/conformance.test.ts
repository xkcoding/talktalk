// Shared conformance suite over both fake modes and the acceptance report (task 3.1; spec
// "Acceptance metrics": 15/15 variants per mode, all refusal cases, zero unexpected writes, zero
// real-I/O calls, zero critical errors).
import { afterAll, describe, expect, test } from "bun:test";

import { isolation } from "../index.ts";
import { auditRun } from "./audit.ts";
import { EVENT_TYPES, REFUSAL_CODES, type OpResult, type RefusalCode, type WriteAccepted } from "./contract.ts";
import { RecordingWritePort, testIdentity } from "./ports.ts";
import { requestKeyOfNext, runScenario, SCENARIOS, startRun, type Run } from "./scenarios.ts";
import { emit, emitRequest, exit, expectTurnStart, script } from "./script.ts";
import { FAKE_CAPABILITIES, FAKE_CAPABILITY_METHODS, type FakeMode } from "./session.ts";

/** Historical workflow baselines (proposal.md); reported apart from protocol results, never as gains. */
const BASELINE = {
  "statusPolls.manualPolls": 55,
  "statusPolls.scheduledStatusCommands": 637,
  "relays.decisionRelays": 42,
};
const MODES: readonly FakeMode[] = ["in-process", "stdio"];

const report = new Map<FakeMode, { passed: number; total: number; variants: Set<string>; refusals: Set<RefusalCode> }>(
  MODES.map((mode) => [mode, { passed: 0, total: 0, variants: new Set(), refusals: new Set() }]),
);
const entry = (mode: FakeMode) => {
  const found = report.get(mode);
  if (found === undefined) throw new Error(mode);
  return found;
};

const started = emit("session/started", { sessionId: "s1" });
const turn = [started, expectTurnStart(1, "go"), emit("turn/started", { turnId: "t1" })];
const refusalCases: Record<
  RefusalCode,
  { agent: ReturnType<typeof script>; act(run: Run): Promise<OpResult<WriteAccepted>> }
> = {
  unsupported: {
    agent: script("unsupported", turn),
    act: (run) => run.session.resume({ threadId: "th1", by: "owner", previousConnEpoch: 1 }, run.ctx()),
  },
  invalid_origin: {
    agent: script("origin", [started]),
    act: (run) => run.session.send({ text: "go" }, run.ctx({ connEpoch: 9 })),
  },
  not_ready: { agent: script("not-ready", [started]), act: (run) => run.session.interrupt(run.ctx()) },
  busy: { agent: script("busy", turn), act: (run) => run.session.send({ text: "again" }, run.ctx()) },
  transport_lost: {
    agent: script("lost", [started, exit(0)]),
    act: async (run) => {
      await run.log.until("process.exited");
      return run.session.send({ text: "go" }, run.ctx());
    },
  },
  protocol_error: {
    agent: script("protocol", [started, emitRequest(4, "request/approval", { action: "exec" })]),
    act: async (run) => {
      const key = await requestKeyOfNext(run, "request.opened");
      return run.session.respond({ requestKey: key, kind: "answers", answers: {} }, run.answerCtx(key));
    },
  },
};

describe.each(MODES)("conformance in %s mode", (mode) => {
  test.each(SCENARIOS.map((scenario) => [scenario.family, scenario] as const))(
    "INV-FAKEAGENT-001 %s: no failures, no unexpected writes, no critical errors",
    async (_family, scenario) => {
      const result = entry(mode);
      result.total += 1;
      const run = await runScenario(mode, scenario);
      for (const event of run.log.events) result.variants.add(event.type);
      expect(run.session.failures).toEqual([]);
      const audit = auditRun({
        identity: run.identity,
        capabilities: FAKE_CAPABILITIES,
        capabilityMethods: FAKE_CAPABILITY_METHODS,
        events: run.log.events,
        writes: run.writes.attempts,
        violations: isolation().log.read(),
      });
      expect(audit).toEqual([]);
      expect(run.log.events.every((event) => event.origin === run.identity)).toBe(true);
      result.passed += 1;
    },
  );

  test.each([...REFUSAL_CODES])("INV-CONTRACT-001 refusal %s writes nothing beyond the setup", async (code) => {
    const result = entry(mode);
    result.total += 1;
    const writes = new RecordingWritePort();
    const capabilities = code === "unsupported" ? { ...FAKE_CAPABILITIES, resume: false } : FAKE_CAPABILITIES;
    const run = await startRun(mode, refusalCases[code].agent, {
      writes,
      capabilities,
      identity: testIdentity({ connEpoch: 2 }),
    });
    await run.log.until("session.started");
    if (code === "unsupported" || code === "busy") await run.session.send({ text: "go" }, run.ctx());
    if (code === "unsupported" || code === "busy") await run.log.until("turn.started");
    const before = writes.writes.length;
    const outcome = await refusalCases[code].act(run);
    expect(outcome.ok ? "ok" : outcome.refusal.code).toBe(code);
    expect(writes.writes).toHaveLength(before);
    result.refusals.add(code);
    result.passed += 1;
    await run.session.close();
  });
});

test("INV-CONTRACT-002 request keys never collide across lanes, epochs and id types", async () => {
  const keys = new Set<string>();
  let probes = 0;
  for (const connEpoch of [1, 2]) {
    for (const lane of [testIdentity(), testIdentity()]) {
      const agent = script("keys", [
        started,
        emitRequest(0, "request/approval", { itemId: "i1", action: "exec" }),
        emitRequest("0", "request/approval", { itemId: "i1", action: "exec" }),
      ]);
      const run = await startRun("in-process", agent, { identity: { ...lane, connEpoch } });
      for (const event of run.log.events)
        if (event.type === "request.opened") {
          keys.add(event.requestKey);
          probes += 1;
        }
    }
  }
  expect(keys.size).toBe(probes);
});

afterAll(() => {
  const lines = ["agent-adapters acceptance report"];
  for (const mode of MODES) {
    const result = entry(mode);
    lines.push(
      `  ${mode}: cases ${result.passed}/${result.total}, event variants ${result.variants.size}/${EVENT_TYPES.length}, ` +
        `refusal codes ${result.refusals.size}/${REFUSAL_CODES.length}`,
    );
  }
  lines.push(`  isolation violations (real I/O): ${isolation().log.read().length}`);
  lines.push(`  historical baseline (not measured here): ${JSON.stringify(BASELINE)}`);
  console.log(lines.join("\n"));
  for (const mode of MODES) {
    const result = entry(mode);
    if (result.total === 0) continue; // filtered run
    expect([...result.variants].toSorted()).toEqual([...EVENT_TYPES].toSorted());
    expect(result.passed).toBe(result.total);
  }
});
