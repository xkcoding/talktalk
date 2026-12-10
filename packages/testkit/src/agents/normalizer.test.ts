// Fake-dialect normalization edge cases: unknown never becomes success, nothing is dropped silently.
import { describe, expect, test } from "bun:test";

import { ACTION_KINDS } from "../../../../packages/protocol/src/index.ts";
import { RecordingWritePort } from "./ports.ts";
import { startRun } from "./scenarios.ts";
import { delay, emit, emitRequest, emitResult, expectDecision, expectTurnStart, script } from "./script.ts";

const started = emit("session/started", { sessionId: "s1" });

describe("turn and item lifecycle", () => {
  test.each([
    ["cancelled", { turnId: "t1", status: "cancelled" }, "unknown"],
    ["timed_out", { turnId: "t1", status: "timed_out" }, "unknown"],
    ["missing", { turnId: "t1" }, "unknown"],
    ["failed", { turnId: "t1", status: "failed" }, "failed"],
    ["completed", { turnId: "t1", status: "completed" }, "completed"],
  ])("turn status %s is reported as %s", async (_name, params, status) => {
    const run = await startRun("in-process", script("status", [started, emit("turn/completed", params)]));
    await run.log.until("turn.completed");
    expect(run.log.events.at(-1)).toMatchObject({ type: "turn.completed", status });
  });

  test("a turn that completes without starting releases the requested turn", async () => {
    const agent = script("no-start", [
      started,
      expectTurnStart(1, "go"),
      emitResult(1, { turnId: "t1" }),
      emit("turn/completed", { turnId: "t1", status: "failed" }),
      expectTurnStart(2, "again"),
    ]);
    const run = await startRun("in-process", agent);
    await run.log.until("session.started");
    await run.session.send({ text: "go" }, run.ctx());
    expect(run.session.snapshot().state).toBe("idle");
    expect((await run.session.send({ text: "again" }, run.ctx())).ok).toBe(true);
  });

  test("a historical resolution does not close a live request", async () => {
    const agent = script("history-resolved", [
      started,
      emitRequest(1, "request/approval", { action: "exec" }),
      emit("request/resolved", { requestId: 1, historical: true }),
      expectDecision(1, "accept"),
    ]);
    const run = await startRun("in-process", agent);
    await run.log.until("request.resolved");
    expect(run.log.events.at(-1)).toMatchObject({ type: "request.resolved", historical: true });
    const [key] = run.session.snapshot().openRequests;
    if (key === undefined) throw new Error("the live request was closed by history");
    const answer = { requestKey: key, kind: "decision", decision: "accept" } as const;
    expect((await run.session.respond(answer, run.answerCtx(key))).ok).toBe(true);
  });

  test("resumed history does not close a live item", async () => {
    const agent = script("history", [
      started,
      emit("item/started", { itemId: "i1", turnId: "t1", kind: "command" }),
      emit("item/completed", { itemId: "i1", turnId: "t0", status: "completed", historical: true }),
    ]);
    const run = await startRun("in-process", agent);
    await run.log.until("item.completed");
    expect(run.session.snapshot().openItems).toEqual(["i1"]);
    expect(run.log.events.at(-1)).toMatchObject({ type: "item.completed", historical: true });
  });
});

describe("nothing is dropped silently", () => {
  test("a response to a turn/start whose write outcome was unknown still settles it", async () => {
    const agent = script("unknown-then-error", [
      started,
      delay(10),
      { op: "emit", frame: { id: 1, error: { code: -32000, message: "model unavailable" } } },
      expectTurnStart(2, "again"),
    ]);
    const run = await startRun("in-process", agent, { writes: new RecordingWritePort().queue("throw") });
    await run.log.until("session.started");
    expect(await run.session.send({ text: "go" }, run.ctx())).toMatchObject({
      refusal: { reason: "write_outcome_unknown" },
    });
    run.scheduler.advance(10);
    expect(run.log.events.at(-1)).toMatchObject({ type: "session.error", code: "agent_error" });
    expect(run.session.snapshot()).toMatchObject({ state: "idle", inFlight: [] });
    expect((await run.session.send({ text: "again" }, run.ctx())).ok).toBe(true);
  });

  test("an error response to turn/start is reported and releases the turn", async () => {
    const agent = script("rpc-error", [
      started,
      expectTurnStart(1, "go"),
      { op: "emit", frame: { id: 1, error: { code: -32000, message: "model unavailable" } } },
      expectTurnStart(2, "again"),
    ]);
    const run = await startRun("in-process", agent);
    await run.log.until("session.started");
    await run.session.send({ text: "go" }, run.ctx());
    expect(run.log.events.at(-1)).toMatchObject({
      type: "session.error",
      code: "agent_error",
      detail: "model unavailable",
    });
    expect(run.session.snapshot()).toMatchObject({ state: "idle" });
    expect((await run.session.send({ text: "again" }, run.ctx())).ok).toBe(true);
  });

  test.each([
    ["a request with id null", { id: null, method: "request/approval", params: { action: "exec" } }],
    ["a resolution with id null", { method: "request/resolved", params: { requestId: null } }],
    ["a resolution with an unsafe id", { method: "request/resolved", params: { requestId: 2 ** 53 } }],
    ["a response to no request", { id: 41, result: {} }],
  ])("%s is a protocol error", async (_name, frame) => {
    const run = await startRun("in-process", script("bad-id", [started, { op: "emit", frame }]));
    await run.log.until("session.error");
    expect(run.log.events.at(-1)).toMatchObject({ type: "session.error", code: "protocol_error" });
  });
});

test.each([...ACTION_KINDS])("action kind %s is kept, not folded into other", async (kind) => {
  const run = await startRun(
    "in-process",
    script("action", [started, emitRequest(1, "request/approval", { action: kind })]),
  );
  await run.log.until("request.opened");
  expect(run.log.events.at(-1)).toMatchObject({ type: "request.opened", action: { kind } });
});
