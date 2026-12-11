// Scripted in-process sessions: injected scheduling, failure observations, no policy (task 2.1).
import { describe, expect, test } from "bun:test";

import { runScenario, SCENARIOS } from "./families.ts";
import { HeldWritePort, RecordingWritePort, testIdentity } from "./ports.ts";
import { requestKeyOfNext, startRun } from "./scenarios.ts";
import {
  delay,
  emit,
  emitRequest,
  emitResult,
  expectDecision,
  expectResume,
  expectTurnStart,
  script,
} from "./script.ts";

const scenario = (family: string) => {
  const found = SCENARIOS.find((entry) => entry.family === family);
  if (found === undefined) throw new Error(`no scenario ${family}`);
  return found;
};
const started = emit("session/started", { sessionId: "s1" });
const offer = (decisions: string[]) =>
  emitRequest(3, "request/approval", { itemId: "i1", action: "exec", availableDecisions: decisions });

describe("in-process fake", () => {
  test("start resolves before the agent speaks, as in stdio: callers must await readiness", async () => {
    const run = await startRun("in-process", script("ready", [started]));
    expect(run.log.events).toEqual([]);
    await run.log.until("session.started");
    expect(run.log.types()).toEqual(["session.started"]);
  });

  test("delays wait for the injected scheduler, not the wall clock", async () => {
    const run = await startRun(
      "in-process",
      script("delay", [started, delay(100), emit("turn/started", { turnId: "t1" })]),
    );
    await run.log.until("session.started");
    expect(run.log.types()).toEqual(["session.started"]);
    run.scheduler.advance(99);
    expect(run.log.types()).toEqual(["session.started"]);
    run.scheduler.advance(1);
    expect(run.log.types()).toEqual(["session.started", "turn.started"]);
    expect(run.log.events[1]?.observedAt).toBe("2025-12-06T05:46:40.100Z");
  });

  test("disconnect after send: loss with the last known state, no resend", async () => {
    const run = await runScenario("in-process", scenario("disconnect-after-send"));
    const [, lost, exited] = run.log.events;
    expect(lost).toMatchObject({
      type: "session.error",
      code: "transport_lost",
      recoverable: false,
      lastKnown: { state: "turn_requested", inFlight: [{ op: "send", outcome: "written" }] },
    });
    expect(exited).toMatchObject({ type: "process.exited", code: null, signal: "SIGTERM" });
    expect(run.results.map((result) => (result.ok ? "ok" : result.refusal.reason))).toEqual(["ok", "closed"]);
    expect(run.writes.writes).toHaveLength(1);
  });

  test("close stops the transport without reporting loss or success", async () => {
    const run = await startRun("in-process", script("idle", [started]));
    await run.log.until("session.started");
    const snapshot = await run.session.close();
    expect(snapshot.state).toBe("closed");
    expect(run.log.types()).toEqual(["session.started", "process.exited"]);
    expect(await run.session.close()).toEqual(snapshot);
    expect(run.session.failures).toEqual([]);
  });

  test("a late answer after the agent cleared the request is refused with its key", async () => {
    const run = await runScenario("in-process", scenario("interrupt-reordered"));
    const late = run.results.at(-1);
    expect(late).toMatchObject({ ok: false, refusal: { code: "invalid_origin", reason: "request_cleared" } });
    expect(late?.ok === false && late.refusal.requestKey).toBeTruthy();
    expect(run.writes.frames()).toMatchObject([{ method: "turn/start" }, { method: "turn/interrupt" }]);
    const order = run.log.types().slice(-3);
    expect(order).toEqual(["turn.completed", "request.resolved", "process.exited"]);
    expect(run.log.events.find((event) => event.type === "request.resolved")).toMatchObject({ resolution: "cleared" });
  });

  test("resume replays history as historical and opens no answerable request", async () => {
    const run = await runScenario("in-process", scenario("resume"));
    expect(run.log.types()).toEqual([
      "session.resumed",
      "turn.started",
      "message.completed",
      "request.opened",
      "process.exited",
    ]);
    expect(run.log.events.slice(1, 4).every((event) => event.historical === true)).toBe(true);
    expect(run.log.events[0]).toMatchObject({ connEpoch: 2 });
    expect(run.results.map((result) => (result.ok ? "ok" : result.refusal.reason))).toEqual(["ok", "request_unknown"]);
  });
});

describe("the write gate decides; the fake never retries", () => {
  test("a refused write delivers nothing and leaves the request answerable", async () => {
    const writes = new RecordingWritePort().queue({ written: false, reason: "stale_claim" });
    const run = await startRun(
      "in-process",
      script("gate", [started, offer(["accept"]), expectDecision(3, "accept")]),
      { writes },
    );
    const key = await requestKeyOfNext(run, "request.opened");
    const answer = { requestKey: key, kind: "decision", decision: "accept" } as const;
    expect(await run.session.respond(answer, run.answerCtx(key))).toMatchObject({ refusal: { reason: "stale_claim" } });
    expect(run.session.snapshot().openRequests).toEqual([key]);
    expect((await run.session.respond(answer, run.answerCtx(key))).ok).toBe(true);
    expect(run.writes.frames()).toEqual([{ id: 3, result: { decision: "accept" } }]);
  });

  test("an unknown write outcome becomes ambiguous and is never resent", async () => {
    const writes = new RecordingWritePort().queue("throw");
    const agent = script("unknown", [
      started,
      offer(["accept"]),
      delay(10),
      emit("request/resolved", { requestId: 3 }),
    ]);
    const run = await startRun("in-process", agent, { writes });
    const key = await requestKeyOfNext(run, "request.opened");
    const answer = { requestKey: key, kind: "decision", decision: "accept" } as const;
    expect(await run.session.respond(answer, run.answerCtx(key))).toMatchObject({
      refusal: { code: "transport_lost", reason: "write_outcome_unknown" },
    });
    expect(await run.session.respond(answer, run.answerCtx(key))).toMatchObject({
      refusal: { reason: "request_answered" },
    });
    run.scheduler.advance(10);
    expect(run.log.events.at(-1)).toMatchObject({ type: "request.resolved", resolution: "ambiguous" });
    expect(run.log.events.at(-1)).not.toHaveProperty("delivery");
    expect(run.writes.attempts.map((write) => write.outcome)).toEqual(["unknown"]);
  });
});

describe("an effect with an unknown outcome is never resent", () => {
  const resumable = script("resumable", [expectResume(1, "th1")]);
  const instruction = { threadId: "th1", by: "owner", previousConnEpoch: 1 } as const;

  test("a second resume after an unknown first one is refused and writes nothing", async () => {
    const writes = new RecordingWritePort().queue("throw");
    const run = await startRun("in-process", resumable, { writes, identity: testIdentity({ connEpoch: 2 }) });
    expect(await run.session.resume(instruction, run.ctx())).toMatchObject({
      refusal: { reason: "write_outcome_unknown" },
    });
    expect(await run.session.resume(instruction, run.ctx())).toMatchObject({
      refusal: { code: "busy", reason: "outcome_unknown" },
    });
    expect(run.writes.writes).toHaveLength(0);
  });

  test('an unknown answer to request 0 does not block request "0" (typed request keys)', async () => {
    const writes = new RecordingWritePort().queue("throw");
    const agent = script("id-types", [
      started,
      emitRequest(0, "request/approval", { action: "exec" }),
      emitRequest("0", "request/approval", { action: "exec" }),
      expectDecision("0", "accept"),
    ]);
    const run = await startRun("in-process", agent, { writes });
    await run.log.until((event) => event.type === "request.opened" && event.request.rpcId === "0");
    const [numeric, text] = run.session.snapshot().openRequests;
    if (numeric === undefined || text === undefined) throw new Error("two requests expected");
    const accept = (key: typeof numeric) => ({ requestKey: key, kind: "decision", decision: "accept" }) as const;
    expect(await run.session.respond(accept(numeric), run.answerCtx(numeric))).toMatchObject({
      refusal: { reason: "write_outcome_unknown" },
    });
    expect(await run.session.respond(accept(text), run.answerCtx(text))).toMatchObject({ ok: true });
  });

  test("an unknown answer to one request does not block answering another", async () => {
    const writes = new RecordingWritePort().queue("throw");
    const agent = script("two-requests", [
      started,
      emitRequest(1, "request/approval", { action: "exec" }),
      emitRequest(2, "request/approval", { action: "exec" }),
      expectDecision(2, "accept"),
    ]);
    const run = await startRun("in-process", agent, { writes });
    await run.log.until((event) => event.type === "request.opened" && event.request.rpcId === 2);
    const [first, second] = run.session.snapshot().openRequests;
    if (first === undefined || second === undefined) throw new Error("two requests expected");
    const accept = (key: typeof first) => ({ requestKey: key, kind: "decision", decision: "accept" }) as const;
    expect(await run.session.respond(accept(first), run.answerCtx(first))).toMatchObject({
      refusal: { reason: "write_outcome_unknown" },
    });
    expect((await run.session.respond(accept(second), run.answerCtx(second))).ok).toBe(true);
  });

  test("the same outbox effect is never written twice", async () => {
    const run = await startRun("in-process", resumable, { identity: testIdentity({ connEpoch: 2 }) });
    const ctx = run.ctx();
    expect((await run.session.resume(instruction, ctx)).ok).toBe(true);
    expect(await run.session.resume(instruction, ctx)).toMatchObject({
      refusal: { code: "busy", reason: "effect_already_sent" },
    });
    expect(run.writes.writes).toHaveLength(1);
  });

  test("an unknown send is settled by its turn/started, not by a bare result (same rule as the audit)", async () => {
    const writes = new RecordingWritePort().queue("throw");
    const agent = script("unknown-result", [
      started,
      delay(10),
      emitResult(1, { turnId: "t1" }),
      delay(10),
      emit("turn/started", { turnId: "t1" }),
    ]);
    const run = await startRun("in-process", agent, { writes });
    await run.log.until("session.started");
    await run.session.send({ text: "go" }, run.ctx());
    run.scheduler.advance(10);
    expect(run.session.snapshot().inFlight).toMatchObject([{ op: "send", outcome: "unknown" }]);
    run.scheduler.advance(10);
    await run.log.until("turn.started");
    expect(run.session.snapshot().inFlight).toEqual([]);
  });

  test("unknown effects are tracked per outbox id; a later turn completion does not clear them", async () => {
    const writes = new RecordingWritePort().queue("throw");
    const agent = script("unknown-send", [
      started,
      delay(10),
      emit("turn/completed", { turnId: "t0", status: "completed" }),
    ]);
    const run = await startRun("in-process", agent, { writes });
    await run.log.until("session.started");
    const ctx = run.ctx();
    await run.session.send({ text: "go" }, ctx);
    run.scheduler.advance(10);
    expect(run.session.snapshot().inFlight).toEqual([{ outboxId: ctx.outboxId, op: "send", outcome: "unknown" }]);
    expect(await run.session.send({ text: "go" }, run.ctx())).toMatchObject({ refusal: { code: "busy" } });
  });
});

describe("a resolution reflects the write's actual outcome", () => {
  test.each([
    ["refused", { written: false, reason: "stale_claim" }],
    ["accepted", { written: true }],
  ] as const)(
    "resolved while the write is pending, then %s: ambiguous, no delivery evidence",
    async (_name, receipt) => {
      const writes = new HeldWritePort();
      const agent = script("pending", [
        started,
        offer(["accept"]),
        delay(10),
        emit("request/resolved", { requestId: 3 }),
      ]);
      const run = await startRun("in-process", agent, { gate: writes });
      const key = await requestKeyOfNext(run, "request.opened");
      const pending = run.session.respond(
        { requestKey: key, kind: "decision", decision: "accept" },
        run.answerCtx(key),
      );
      run.scheduler.advance(10);
      writes.release(receipt);
      await pending;
      const resolved = run.log.events.find((event) => event.type === "request.resolved");
      expect(resolved).toMatchObject({ resolution: "ambiguous" });
      expect(resolved).not.toHaveProperty("delivery");
    },
  );

  test.each([
    ["written", { written: true }],
    ["unknown", "throw"],
  ] as const)(
    "resolved before the pending answer settles (%s): no effect leaks, the session stays usable",
    async (_name, outcome) => {
      const writes = new HeldWritePort();
      const agent = script("settle-order", [
        started,
        offer(["accept"]),
        delay(10),
        emit("request/resolved", { requestId: 3 }),
        ...(outcome === "throw" ? [] : [expectDecision(3, "accept")]),
        expectTurnStart(1, "go"),
      ]);
      const run = await startRun("in-process", agent, { gate: writes });
      const key = await requestKeyOfNext(run, "request.opened");
      const pending = run.session.respond(
        { requestKey: key, kind: "decision", decision: "accept" },
        run.answerCtx(key),
      );
      run.scheduler.advance(10);
      if (outcome === "throw") writes.fail();
      else writes.release(outcome);
      await pending;
      expect(run.session.snapshot().inFlight).toEqual([]);
      writes.autoRelease = true;
      expect((await run.session.send({ text: "go" }, run.ctx())).ok).toBe(true);
    },
  );
});

describe("decisions are encoded as supplied, never chosen", () => {
  test.each([
    ["accept not offered", ["decline"], "accept", "unsupported:decision_unavailable"],
    ["decline is always allowed", ["accept"], "decline", "ok"],
    ["no list offered", undefined, "accept", "ok"],
  ] as const)("%s", async (_name, decisions, decision, expected) => {
    const request =
      decisions === undefined ? emitRequest(3, "request/approval", { action: "exec" }) : offer([...decisions]);
    const run = await startRun("in-process", script("decide", [started, request, expectDecision(3, decision)]));
    const key = await requestKeyOfNext(run, "request.opened");
    const result = await run.session.respond({ requestKey: key, kind: "decision", decision }, run.answerCtx(key));
    expect(result.ok ? "ok" : `${result.refusal.code}:${result.refusal.reason}`).toBe(expected);
    expect(run.writes.writes).toHaveLength(expected === "ok" ? 1 : 0);
  });

  test("an answer of the wrong kind is a protocol error", async () => {
    const run = await startRun("in-process", script("kind", [started, offer(["accept"])]));
    const key = await requestKeyOfNext(run, "request.opened");
    const result = await run.session.respond({ requestKey: key, kind: "answers", answers: {} }, run.answerCtx(key));
    expect(result).toMatchObject({ refusal: { code: "protocol_error", reason: "answer_kind_mismatch" } });
  });
});
