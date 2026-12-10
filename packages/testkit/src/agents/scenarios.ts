// Conformance scenarios: one script and one client plan per scenario family, run unchanged in
// both fake modes. Ordering uses event gates and the virtual scheduler, never sleeps.
import { isRequestKey, newId, type RequestKey } from "../../../../packages/protocol/src/index.ts";
import {
  cancelWithFallback,
  type CancelReport,
  type EffectContext,
  type OpResult,
  type SessionIdentity,
  type WriteAccepted,
  type WritePort,
} from "./contract.ts";
import { ScriptedLaneControl } from "./lane-control.ts";
import {
  counterIds,
  effectContext,
  EventLog,
  RecordingWritePort,
  testIdentity,
  testInstance,
  virtualClock,
  VirtualScheduler,
} from "./ports.ts";
import {
  delay,
  emit,
  emitRequest,
  emitResult,
  exit,
  expectDecision,
  expectFrame,
  expectInterrupt,
  expectResume,
  expectTurnStart,
  raw,
  redeliver,
  script,
  type Script,
} from "./script.ts";
import { FakeDriver, type FakeDriverOptions, type FakeMode, type FakeSession } from "./session.ts";

export interface Run {
  readonly mode: FakeMode;
  readonly identity: SessionIdentity;
  readonly session: FakeSession;
  readonly log: EventLog;
  readonly writes: RecordingWritePort;
  readonly scheduler: VirtualScheduler;
  readonly lane: ScriptedLaneControl;
  /** Every operation result, in call order. */
  readonly results: OpResult<WriteAccepted>[];
  ctx(overrides?: Partial<EffectContext>): EffectContext;
  /** The caller's context for answering `requestKey` (state precondition `sending`). */
  answerCtx(requestKey: RequestKey, kind?: "approval" | "question"): EffectContext;
  record(result: Promise<OpResult<WriteAccepted>>): Promise<OpResult<WriteAccepted>>;
}

export interface StartOptions extends Partial<Omit<FakeDriverOptions, "mode" | "scheduler">> {
  readonly identity?: SessionIdentity;
  readonly writes?: RecordingWritePort;
  /** A write gate to use instead of `writes` (e.g. one whose outcome the test releases later). */
  readonly gate?: WritePort;
}

/** Starts one fake session; throws if the driver refuses (refusals are tested separately). */
export async function startRun(mode: FakeMode, agent: Script, options: StartOptions = {}): Promise<Run> {
  const scheduler = new VirtualScheduler();
  const identity = options.identity ?? testIdentity();
  const writes = options.writes ?? new RecordingWritePort();
  const lane = new ScriptedLaneControl({ resolveAgentPath: () => "/opt/fake/libexec/fake-agent-1.0.0" });
  const log = new EventLog();
  writes.observe(() => log.events.length);
  const driver = new FakeDriver({ ...options, mode, scheduler, script: options.script ?? agent });
  const started = await driver.start({
    instance: testInstance(identity),
    identity,
    ports: { clock: virtualClock(scheduler), write: options.gate ?? writes, laneControl: lane },
    onEvent: log.push,
  });
  if (!started.ok) throw new Error(`fake driver refused: ${started.refusal.reason}`);
  const session = driver.sessions[0];
  if (session === undefined) throw new Error("fake driver started no session");
  const results: OpResult<WriteAccepted>[] = [];
  const ids = counterIds();
  const ctx = (overrides: Partial<EffectContext> = {}) =>
    effectContext(identity, { outboxId: newId("effect", ids), ...overrides });
  return {
    mode,
    identity,
    session,
    log,
    writes,
    scheduler,
    lane,
    results,
    ctx,
    answerCtx: (requestKey, kind = "approval") => {
      const state = kind === "approval" ? { approvalState: "sending" as const } : { questionState: "sending" as const };
      const preconditions = {
        controlVersion: 1,
        attemptGeneration: identity.generation,
        mandateVersion: 1,
        requestKey,
      };
      return ctx({ preconditions: { ...preconditions, ...state } });
    },
    record: async (result) => {
      const settled = await result;
      results.push(settled);
      return settled;
    },
  };
}

export async function requestKeyOfNext(run: Run, type: "request.opened" | "question.asked"): Promise<RequestKey> {
  const event = await run.log.until(type);
  const key = "requestKey" in event ? event.requestKey : undefined;
  if (!isRequestKey(key)) throw new Error(`${type} without a request key`);
  return key;
}

const started = emit("session/started", { sessionId: "s1", threadId: "th1" });
const turn = [
  expectTurnStart(1, "build it"),
  emitResult(1, { turnId: "t1" }),
  emit("turn/started", { threadId: "th1", turnId: "t1" }),
];
const command = emit("item/started", { itemId: "i1", turnId: "t1", kind: "command", detail: "bun test" });
const approval = (id: number | string, extra: Record<string, unknown> = {}) =>
  emitRequest(id, "request/approval", {
    itemId: "i1",
    threadId: "th1",
    turnId: "t1",
    kind: "commandExecution",
    action: "exec",
    summary: "bun test",
    availableDecisions: ["accept", "decline"],
    ...extra,
  });

/** Cancel reports of interrupt-reordered runs, for assertions. */
export const cancels = new WeakMap<Run, CancelReport>();

export interface Scenario {
  readonly family: string;
  readonly script: Script;
  readonly options?: StartOptions;
  drive(run: Run): Promise<void>;
}

export const SCENARIOS: readonly Scenario[] = [
  {
    family: "lifecycle",
    script: script("lifecycle", [
      started,
      ...turn,
      emit("plan/updated", { turnId: "t1", steps: [{ step: "read", status: "in_progress" }] }),
      emit("message/delta", { messageId: "m1", turnId: "t1", delta: "Work" }),
      emit("message/completed", { messageId: "m1", turnId: "t1", text: "Working" }),
      command,
      approval(0),
      expectDecision(0, "accept"),
      emit("request/resolved", { requestId: 0 }),
      emit("item/completed", { itemId: "i1", turnId: "t1", status: "completed", outcome: "exit 0" }),
      emitRequest("q-1", "request/question", {
        turnId: "t1",
        questions: [{ id: "q1", text: "Which?", options: ["a", "b"] }],
      }),
      expectFrame({ id: "q-1", result: { answers: { q1: ["a"] } } }),
      emit("request/resolved", { requestId: "q-1" }),
      emit("usage", { turnId: "t1", counters: { inputTokens: 10, outputTokens: 5 } }),
      emit("error", { detail: "rate limited, continuing" }),
      emit("message/completed", { messageId: "m2", turnId: "t1", text: "Task done and accepted." }),
      emit("turn/completed", { turnId: "t1", status: "completed" }),
      exit(0),
    ]),
    async drive(run) {
      await run.log.until("session.started");
      await run.record(run.session.send({ text: "build it" }, run.ctx()));
      const key = await requestKeyOfNext(run, "request.opened");
      await run.record(
        run.session.respond({ requestKey: key, kind: "decision", decision: "accept" }, run.answerCtx(key)),
      );
      const question = await requestKeyOfNext(run, "question.asked");
      const answers = { q1: ["a"] };
      await run.record(
        run.session.respond({ requestKey: question, kind: "answers", answers }, run.answerCtx(question, "question")),
      );
      await run.log.until("process.exited");
    },
  },
  {
    family: "interrupt-reordered",
    script: script("interrupt-reordered", [
      started,
      ...turn,
      command,
      approval(0),
      expectInterrupt(2, "t1"),
      emit("turn/completed", { turnId: "t1", status: "interrupted" }),
      emit("request/resolved", { requestId: 0 }),
      delay(50),
      exit(0),
    ]),
    async drive(run) {
      await run.log.until("session.started");
      await run.record(run.session.send({ text: "build it" }, run.ctx()));
      const key = await requestKeyOfNext(run, "request.opened");
      run.lane.startCommand(4242);
      const cancel = await cancelWithFallback(
        {
          interrupt: () => run.record(run.session.interruptAndObserve(run.ctx())),
          commandsRunning: () => run.session.commandsRunning(),
        },
        run.lane,
        { scheduler: run.scheduler, stepTimeoutMs: 1000 },
      );
      cancels.set(run, cancel);
      await run.log.until("request.resolved");
      await run.record(
        run.session.respond({ requestKey: key, kind: "decision", decision: "accept" }, run.answerCtx(key)),
      );
      await run.scheduler.whenPending();
      run.scheduler.advance(50);
      await run.log.until("process.exited");
    },
  },
  {
    family: "disconnect-after-send",
    script: script("disconnect-after-send", [started, expectTurnStart(1, "build it"), exit(null, "SIGTERM")]),
    async drive(run) {
      await run.log.until("session.started");
      await run.record(run.session.send({ text: "build it" }, run.ctx()));
      await run.log.until("process.exited");
      await run.record(run.session.send({ text: "build it" }, run.ctx()));
    },
  },
  {
    family: "malformed-duplicate",
    script: script("malformed-duplicate", [
      started,
      raw('{"method":"item/started",'),
      approval(5, { action: "write", kind: "fileChange", itemId: "i9" }),
      redeliver(3),
      emitRequest(2 ** 53, "request/approval", { action: "exec" }),
      emit("vendor/telemetry", { bytes: 12 }),
      emit("task/done", { accepted: true }),
      exit(0),
    ]),
    async drive(run) {
      await run.log.until("process.exited");
    },
  },
  {
    family: "resume",
    options: { identity: testIdentity({ connEpoch: 2 }) },
    script: script("resume", [
      expectResume(1, "th1"),
      emit("session/resumed", { sessionId: "s1", threadId: "th1" }),
      emit("turn/started", { turnId: "t0", historical: true }),
      emit("message/completed", { messageId: "m0", turnId: "t0", text: "earlier", historical: true }),
      emitRequest(7, "request/approval", { turnId: "t0", action: "exec", historical: true }),
    ]),
    async drive(run) {
      await run.record(run.session.resume({ threadId: "th1", by: "owner", previousConnEpoch: 1 }, run.ctx()));
      const key = await requestKeyOfNext(run, "request.opened");
      await run.record(
        run.session.respond({ requestKey: key, kind: "decision", decision: "accept" }, run.answerCtx(key)),
      );
      await run.session.close();
    },
  },
];

/** Runs one scenario to completion. */
export async function runScenario(mode: FakeMode, scenario: Scenario, identity?: SessionIdentity): Promise<Run> {
  const options = identity === undefined ? scenario.options : { ...scenario.options, identity };
  const run = await startRun(mode, scenario.script, options);
  await scenario.drive(run);
  return run;
}
