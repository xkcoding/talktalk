// Driver / instance / session separation, readiness and capability refusals (task 1.2).
import { describe, expect, test } from "bun:test";
import path from "node:path";

import { isolation } from "../index.ts";
import {
  coverageGaps,
  coverageOf,
  readinessFrom,
  requestStateOk,
  versionStatus,
  type DiscoveryProbe,
  type InstanceConfig,
  type OpResult,
  type SessionIdentity,
  type WriteAccepted,
  type WritePort,
} from "./contract.ts";
import { ScriptedLaneControl } from "./lane-control.ts";
import {
  effectContext,
  EventLog,
  RecordingWritePort,
  testIdentity,
  testInstance,
  virtualClock,
  VirtualScheduler,
} from "./ports.ts";
import { startRun, type Run } from "./scenarios.ts";
import { emit, exit, expectTurnStart, script } from "./script.ts";
import { FAKE_CAPABILITIES, FakeDriver } from "./session.ts";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const startedOnly = script("started", [emit("session/started", { sessionId: "s1" })]);
const inTurn = script("in-turn", [
  emit("session/started", { sessionId: "s1" }),
  expectTurnStart(1, "go"),
  emit("turn/started", { turnId: "t1" }),
]);

test("the testkit contract is byte-identical to apps/core/src/adapters/contract.ts", async () => {
  const canonical = await Bun.file(path.join(ROOT, "apps/core/src/adapters/contract.ts")).text();
  expect(await Bun.file(path.join(import.meta.dir, "contract.ts")).text()).toBe(canonical);
});

test.each<[string, "approval" | "question", object, boolean]>([
  ["approval in sending", "approval", { approvalState: "sending" }, true],
  ["approval pending", "approval", { approvalState: "pending" }, false],
  ["approval state missing", "approval", {}, false],
  ["question in sending", "question", { questionState: "sending" }, true],
  ["question with only an approval state", "question", { approvalState: "sending" }, false],
])("request state precondition: %s", (_name, kind, state, ok) => {
  const identity = testIdentity();
  const base = effectContext(identity);
  expect(requestStateOk(kind, { ...base, preconditions: { ...base.preconditions, ...state } })).toBe(ok);
});

describe("readiness is a fact, never a decision", () => {
  const identity = testIdentity();
  const optIn = { version: "1.1.0", recordedAt: "2026-12-10T09:00:00.000Z" };
  const cases: [string, Partial<InstanceConfig>, DiscoveryProbe, string, string][] = [
    ["not installed", {}, { installed: false, loggedIn: false }, "not_installed", "unknown"],
    ["not logged in", {}, { installed: true, loggedIn: false, version: "1.0.0" }, "not_logged_in", "tested"],
    ["tested version", {}, { installed: true, loggedIn: true, version: "1.0.0" }, "ready", "tested"],
    ["untested version", {}, { installed: true, loggedIn: true, version: "1.1.0" }, "untested", "untested"],
    [
      "opt-in for that exact version",
      { versionOptIn: optIn },
      { installed: true, loggedIn: true, version: "1.1.0" },
      "ready",
      "opted_in",
    ],
    [
      "opt-in for another version",
      { versionOptIn: optIn },
      { installed: true, loggedIn: true, version: "1.2.0" },
      "untested",
      "untested",
    ],
  ];
  test.each(cases)("%s", (_name, overrides, probe, status, version) => {
    const readiness = readinessFrom(testInstance(identity, overrides), FAKE_CAPABILITIES, probe);
    expect(`${readiness.status}/${readiness.versionStatus}`).toBe(`${status}/${version}`);
    expect(readiness.coverageGaps).toContain("create");
    expect(readiness.coverageGaps).not.toContain("exec");
  });

  test("no detected version is unknown; only gated classes leave the gap list", () => {
    expect(versionStatus(FAKE_CAPABILITIES, testInstance(identity))).toBe("unknown");
    expect(coverageGaps(FAKE_CAPABILITIES)).not.toContain("network");
    expect(coverageGaps({ ...FAKE_CAPABILITIES, approvalCoverage: {} })).toContain("exec");
  });

  test("undeclared approval coverage is unknown, never gated", () => {
    expect(coverageOf(FAKE_CAPABILITIES, "trust_config")).toBe("unknown");
    expect(coverageOf(FAKE_CAPABILITIES, "create")).toBe("not_gated");
  });

  test("discovery of a real agent path executes nothing and starts no task", async () => {
    const driver = new FakeDriver({ mode: "stdio", scheduler: new VirtualScheduler(), script: startedOnly });
    const readiness = await driver.discover(testInstance(identity, { executablePath: "codex" }));
    expect(readiness.status).toBe("ready");
    expect(driver.sessions).toHaveLength(0);
    expect(isolation().log.read()).toEqual([]);
  });
});

const noLane = new ScriptedLaneControl({ resolveAgentPath: () => "/x" });

async function startOn(driver: FakeDriver, identity: SessionIdentity, instance: InstanceConfig, writes: WritePort) {
  const log = new EventLog();
  const scheduler = new VirtualScheduler();
  const ports = { clock: virtualClock(scheduler), write: writes, laneControl: noLane };
  const result = await driver.start({ instance, identity, ports, onEvent: log.push });
  return { result, log };
}

describe("INV-CONTRACT-001 driver, instance and session stay separate", () => {
  test.each<[string, DiscoveryProbe | undefined, boolean, string]>([
    ["ready instance", undefined, false, "started"],
    ["untested version", { installed: true, loggedIn: true, version: "9.9.9" }, false, "not_ready:untested"],
    ["no login", { installed: true, loggedIn: false }, false, "not_ready:not_logged_in"],
    ["instance of another identity", undefined, true, "invalid_origin:instance_mismatch"],
  ])("start: %s", async (_name, probe, foreign, expected) => {
    const scheduler = new VirtualScheduler();
    const driver = new FakeDriver({
      mode: "in-process",
      scheduler,
      script: startedOnly,
      ...(probe === undefined ? {} : { probe: () => probe }),
    });
    const identity = testIdentity();
    const instance = testInstance(foreign ? testIdentity() : identity);
    const { result } = await startOn(driver, identity, instance, new RecordingWritePort());
    expect(result.ok ? "started" : `${result.refusal.code}:${result.refusal.reason}`).toBe(expected);
  });

  test("two instances of one driver keep distinct sessions and origins; crossed contexts write nothing", async () => {
    const driver = new FakeDriver({ mode: "in-process", scheduler: new VirtualScheduler(), script: startedOnly });
    const writes = new RecordingWritePort();
    const [one, two] = [testIdentity(), testIdentity()];
    const a = await startOn(driver, one, testInstance(one, { model: "m-a" }), writes);
    const b = await startOn(driver, two, testInstance(two, { model: "m-b" }), writes);
    await Promise.all([a.log.until("session.started"), b.log.until("session.started")]);
    const [sessionA, sessionB] = driver.sessions;
    expect(sessionA).not.toBe(sessionB);
    expect(a.log.events.map((event) => event.origin)).toEqual([one]);
    expect(b.log.events.map((event) => event.origin)).toEqual([two]);
    const crossed = await sessionA?.send({ text: "go" }, effectContext(two));
    expect(crossed).toEqual({ ok: false, refusal: { code: "invalid_origin", reason: "attempt_mismatch" } });
    expect(writes.writes).toHaveLength(0);
  });
});

// Both modes: every test awaits readiness instead of relying on the in-process start being synchronous.
describe.each(["in-process", "stdio"] as const)("refusals write nothing (%s)", (mode) => {
  const cases: [string, (run: Run) => Promise<OpResult<WriteAccepted>>, string][] = [
    [
      "older generation",
      (run) => run.session.send({ text: "go" }, run.ctx({ attempt: { ...run.ctx().attempt, generation: 0 } })),
      "invalid_origin:generation_mismatch",
    ],
    [
      "precondition generation",
      (run) =>
        run.session.send(
          { text: "go" },
          run.ctx({ preconditions: { controlVersion: 1, attemptGeneration: 2, mandateVersion: 1 } }),
        ),
      "invalid_origin:generation_mismatch",
    ],
    [
      "another lane",
      (run) => run.session.send({ text: "go" }, effectContext(run.identity, { laneId: testIdentity().laneId })),
      "invalid_origin:lane_mismatch",
    ],
    [
      "another epoch",
      (run) => run.session.send({ text: "go" }, effectContext(run.identity, { connEpoch: 2 })),
      "invalid_origin:epoch_mismatch",
    ],
    ["interrupt without a turn", (run) => run.session.interrupt(run.ctx()), "not_ready:no_active_turn"],
    [
      "resume reusing the epoch",
      (run) => run.session.resume({ threadId: "th1", by: "owner", previousConnEpoch: 1 }, run.ctx()),
      "invalid_origin:epoch_reused",
    ],
  ];
  test.each(cases)("%s", async (_name, act, expected) => {
    const run = await startRun(mode, startedOnly);
    await run.log.until("session.started");
    const result = await act(run);
    expect(result.ok ? "ok" : `${result.refusal.code}:${result.refusal.reason}`).toBe(expected);
    expect(run.writes.writes).toHaveLength(0);
    await run.session.close();
  });

  test("send before session start is not_ready; a second turn while one is active is busy", async () => {
    const early = await startRun(mode, script("silent", [expectTurnStart(1, "go"), exit(0)]));
    expect(await early.session.send({ text: "go" }, early.ctx())).toMatchObject({ refusal: { code: "not_ready" } });
    await early.session.close();
    const run = await startRun(mode, inTurn);
    await run.log.until("session.started");
    expect((await run.session.send({ text: "go" }, run.ctx())).ok).toBe(true);
    await run.log.until("turn.started");
    expect(await run.session.send({ text: "again" }, run.ctx())).toMatchObject({
      refusal: { code: "busy", reason: "turn_active" },
    });
    expect(run.writes.writes).toHaveLength(1);
    await run.session.close();
  });

  test.each([
    ["resume", { ...FAKE_CAPABILITIES, resume: false }, "resume_unsupported"],
    ["cancel", { ...FAKE_CAPABILITIES, cancel: false }, "cancel_unsupported"],
  ] as const)("%s not advertised: unsupported, not emulated", async (name, capabilities, reason) => {
    const run = await startRun(mode, inTurn, { capabilities, identity: testIdentity({ connEpoch: 2 }) });
    await run.log.until("session.started");
    await run.session.send({ text: "go" }, run.ctx());
    await run.log.until("turn.started");
    const result =
      name === "resume"
        ? await run.session.resume({ threadId: "th1", by: "owner", previousConnEpoch: 1 }, run.ctx())
        : await run.session.interrupt(run.ctx());
    expect(result).toEqual({ ok: false, refusal: { code: "unsupported", reason } });
    expect(run.writes.writes).toHaveLength(1);
    await run.session.close();
  });
});
