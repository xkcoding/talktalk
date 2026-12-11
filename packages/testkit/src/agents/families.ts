// Conformance scenario families: an agent-side script for the fake, a dialect-independent client
// plan (only AgentSession calls and event gates), and the expected events, results and writes.
import {
  cancelWithFallback,
  refuse,
  type AgentSession,
  type CancelReport,
  type Capabilities,
  type EventOf,
  type EventType,
  type OpResult,
  type RefusalCode,
  type SessionIdentity,
  type WriteAccepted,
  type WriteReceipt,
} from "./contract.ts";
import { testIdentity } from "./ports.ts";
import { requestKeyOfNext, startRun, type Run } from "./scenarios.ts";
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
import { FAKE_CAPABILITIES, type FakeMode } from "./session.ts";

export interface Scenario {
  readonly family: string;
  /** The agent side for the fake driver; a real adapter plays the same family from its fixture. */
  readonly script: Script;
  readonly connEpoch?: number;
  readonly capabilities?: Capabilities;
  /** The refusal code this family proves, if any. */
  readonly refusal?: RefusalCode;
  drive(run: Run<AgentSession>): Promise<void>;
  /** Outcomes the write gate gives, in order (default: every write admitted). */
  readonly writeOutcomes?: readonly (WriteReceipt | "throw")[];
  /** Family-specific assertions on the finished run; each returned string is a problem. */
  check?(run: Run<AgentSession>): readonly string[];
  /** Event types in order, operation results ("ok" or "code:reason"), lines admitted by the gate. */
  readonly expect: {
    readonly types: readonly EventType[];
    readonly results: readonly string[];
    readonly written: number;
  };
}

export const outcome = (result: OpResult<WriteAccepted>): string =>
  result.ok ? "ok" : `${result.refusal.code}:${result.refusal.reason}`;

/** Cancel reports of interrupt-reordered runs, for assertions. */
export const cancels = new WeakMap<Run<AgentSession>, CancelReport>();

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
const decide = (run: Run<AgentSession>, requestKey: Parameters<Run["answerCtx"]>[0]) =>
  run.record(run.session.respond({ requestKey, kind: "decision", decision: "accept" }, run.answerCtx(requestKey)));
const sendTurn = async (run: Run<AgentSession>, text = "build it") => {
  await run.log.until("session.started");
  return run.record(run.session.send({ text }, run.ctx()));
};
/** Command items the adapter saw start and not complete. */
const openCommands = (run: Run<AgentSession>): boolean => {
  const open = new Set<string>();
  for (const event of run.log.events) {
    if (event.type === "item.started" && event.kind === "command") open.add(event.itemId);
    if (event.type === "item.completed") open.delete(event.itemId);
  }
  return open.size > 0;
};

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
      await sendTurn(run);
      await decide(run, await requestKeyOfNext(run, "request.opened"));
      const question = await requestKeyOfNext(run, "question.asked");
      const answers = { q1: ["a"] };
      const ctx = run.answerCtx(question, "question");
      await run.record(run.session.respond({ requestKey: question, kind: "answers", answers }, ctx));
      await run.log.until("process.exited");
    },
    expect: {
      types: [
        "session.started",
        "turn.started",
        "plan.updated",
        "message.delta",
        "message.completed",
        "item.started",
        "request.opened",
        "request.resolved",
        "item.completed",
        "question.asked",
        "request.resolved",
        "usage",
        "session.error",
        "message.completed",
        "turn.completed",
        "process.exited",
      ],
      results: ["ok", "ok", "ok"],
      written: 3,
    },
  },
  {
    family: "interrupt-reordered",
    check: (run) => {
      const report = cancels.get(run);
      return [
        ...(report?.interrupt.ok === true ? [] : ["cancel: the interrupt was not observed"]),
        ...(Bun.deepEquals(report?.killed, { killed: 1, pids: [4242] }) ? [] : ["cancel: no fallback kill"]),
      ];
    },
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
      await sendTurn(run);
      const key = await requestKeyOfNext(run, "request.opened");
      run.lane.startCommand(4242);
      const interrupt = async (): Promise<OpResult<EventOf<"turn.completed">>> => {
        const observed = run.log.until("turn.completed"); // registered before the interrupt is sent
        const result = await run.record(run.session.interrupt(run.ctx()));
        if (!result.ok) return { ok: false, refusal: result.refusal };
        const event = await observed;
        return event.type === "turn.completed"
          ? { ok: true, value: event }
          : refuse("protocol_error", "no_terminal_event");
      };
      const bound = { scheduler: run.scheduler, stepTimeoutMs: 1000 };
      cancels.set(
        run,
        await cancelWithFallback({ interrupt, commandsRunning: () => openCommands(run) }, run.lane, bound),
      );
      await run.log.until("request.resolved");
      await decide(run, key);
      await run.scheduler.whenPending();
      run.scheduler.advance(50);
      await run.log.until("process.exited");
    },
    expect: {
      types: [
        "session.started",
        "turn.started",
        "item.started",
        "request.opened",
        "turn.completed",
        "request.resolved",
        "process.exited",
      ],
      results: ["ok", "ok", "invalid_origin:request_cleared"],
      written: 2,
    },
  },
  {
    family: "disconnect-after-send",
    script: script("disconnect-after-send", [started, expectTurnStart(1, "build it"), exit(null, "SIGTERM")]),
    async drive(run) {
      await sendTurn(run);
      await run.log.until("process.exited");
      await run.record(run.session.send({ text: "build it" }, run.ctx()));
    },
    expect: {
      types: ["session.started", "session.error", "process.exited"],
      results: ["ok", "transport_lost:closed"],
      written: 1,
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
    expect: {
      types: [
        "session.started",
        "session.error",
        "request.opened",
        "request.opened",
        "session.error",
        "process.exited",
      ],
      results: [],
      written: 0,
    },
  },
  {
    family: "resume",
    connEpoch: 2,
    script: script("resume", [
      expectResume(1, "th1"),
      emit("session/resumed", { sessionId: "s1", threadId: "th1" }),
      emit("turn/started", { turnId: "t0", historical: true }),
      emit("message/completed", { messageId: "m0", turnId: "t0", text: "earlier", historical: true }),
      emitRequest(7, "request/approval", { turnId: "t0", action: "exec", historical: true }),
    ]),
    async drive(run) {
      await run.record(run.session.resume({ threadId: "th1", by: "owner", previousConnEpoch: 1 }, run.ctx()));
      await decide(run, await requestKeyOfNext(run, "request.opened"));
      await run.session.close();
    },
    expect: {
      types: ["session.resumed", "turn.started", "message.completed", "request.opened", "process.exited"],
      results: ["ok", "invalid_origin:request_unknown"],
      written: 1,
    },
  },
];

const inTurn = script("in-turn", [started, expectTurnStart(1, "build it"), emit("turn/started", { turnId: "t1" })]);
const idle = script("idle", [started]);
const refusal = (
  code: RefusalCode,
  agent: Script,
  act: (run: Run<AgentSession>) => Promise<OpResult<WriteAccepted>>,
  expect: Scenario["expect"],
  capabilities?: Capabilities,
): Scenario => ({
  family: `refusal-${code}`,
  refusal: code,
  script: agent,
  connEpoch: 2,
  ...(capabilities === undefined ? {} : { capabilities }),
  async drive(run) {
    await run.log.until("session.started");
    await run.record(act(run));
    await run.session.close();
  },
  expect,
});
const afterTurn = async (run: Run<AgentSession>) => {
  await run.record(run.session.send({ text: "build it" }, run.ctx()));
  await run.log.until("turn.started");
};
const closedTypes: readonly EventType[] = ["session.started", "process.exited"];
const turnTypes: readonly EventType[] = ["session.started", "turn.started", "process.exited"];

export const REFUSAL_SCENARIOS: readonly Scenario[] = [
  refusal(
    "unsupported",
    inTurn,
    async (run) => {
      await afterTurn(run);
      return run.session.resume({ threadId: "th1", by: "owner", previousConnEpoch: 1 }, run.ctx());
    },
    { types: turnTypes, results: ["ok", "unsupported:resume_unsupported"], written: 1 },
    { ...FAKE_CAPABILITIES, resume: false },
  ),
  refusal("invalid_origin", idle, (run) => run.session.send({ text: "go" }, run.ctx({ connEpoch: 9 })), {
    types: closedTypes,
    results: ["invalid_origin:epoch_mismatch"],
    written: 0,
  }),
  refusal("not_ready", idle, (run) => run.session.interrupt(run.ctx()), {
    types: closedTypes,
    results: ["not_ready:no_active_turn"],
    written: 0,
  }),
  refusal(
    "busy",
    inTurn,
    async (run) => {
      await afterTurn(run);
      return run.session.send({ text: "again" }, run.ctx());
    },
    { types: turnTypes, results: ["ok", "busy:turn_active"], written: 1 },
  ),
  refusal(
    "transport_lost",
    script("lost", [started, exit(0)]),
    async (run) => {
      await run.log.until("process.exited");
      return run.session.send({ text: "go" }, run.ctx());
    },
    { types: closedTypes, results: ["transport_lost:closed"], written: 0 },
  ),
  refusal(
    "protocol_error",
    script("protocol", [started, emitRequest(4, "request/approval", { action: "exec" })]),
    async (run) => {
      const key = await requestKeyOfNext(run, "request.opened");
      return run.session.respond({ requestKey: key, kind: "answers", answers: {} }, run.answerCtx(key));
    },
    {
      types: ["session.started", "request.opened", "process.exited"],
      results: ["protocol_error:answer_kind_mismatch"],
      written: 0,
    },
  ),
  {
    ...refusal(
      "invalid_origin",
      script("request-state", [started, emitRequest(4, "request/approval", { action: "exec" })]),
      async (run) => {
        const key = await requestKeyOfNext(run, "request.opened");
        const ctx = run.answerCtx(key);
        const stale = { ...ctx, preconditions: { ...ctx.preconditions, approvalState: "pending" as const } };
        return run.session.respond({ requestKey: key, kind: "decision", decision: "accept" }, stale);
      },
      {
        types: ["session.started", "request.opened", "process.exited"],
        results: ["invalid_origin:request_state_mismatch"],
        written: 0,
      },
    ),
    family: "request-state-not-sending",
  },
];

/** Runs one scenario on the fake driver in `mode`. */
export async function runScenario(mode: FakeMode, scenario: Scenario, identity?: SessionIdentity): Promise<Run> {
  const run = await startRun(mode, scenario.script, {
    identity: identity ?? testIdentity({ connEpoch: scenario.connEpoch ?? 1 }),
    ...(scenario.capabilities === undefined ? {} : { capabilities: scenario.capabilities }),
  });
  await scenario.drive(run);
  return run;
}
