// Event variants, request identity, source identity and effect context (task 1.3).
import { describe, expect, test } from "bun:test";

import type { RequestKey } from "../../../../packages/protocol/src/index.ts";
import { EVENT_TYPES, requestKeyOf, type EffectContext, type EventType, type RequestRef } from "./contract.ts";
import { runScenario, SCENARIOS } from "./families.ts";
import { RecordingWritePort, testIdentity } from "./ports.ts";
import { requestKeyOfNext, startRun, type Run } from "./scenarios.ts";
import { emit, emitRequest, expectDecision, redeliver, script } from "./script.ts";

const scenario = (family: string) => {
  const found = SCENARIOS.find((entry) => entry.family === family);
  if (found === undefined) throw new Error(`no scenario ${family}`);
  return found;
};
const keyOf = (ref: RequestRef): RequestKey => {
  const result = requestKeyOf(ref);
  if (!result.ok) throw new Error(result.refusal.reason);
  return result.value;
};

describe("INV-CONTRACT-002 request keys keep connection and wire identity", () => {
  const { laneId } = testIdentity();
  const otherLane = testIdentity().laneId;

  test('number 0, string "0", another lane and another epoch are four different requests', () => {
    const keys = [
      keyOf({ laneId, connEpoch: 1, rpcId: 0 }),
      keyOf({ laneId, connEpoch: 1, rpcId: "0" }),
      keyOf({ laneId: otherLane, connEpoch: 1, rpcId: 0 }),
      keyOf({ laneId, connEpoch: 2, rpcId: 0 }),
    ];
    expect(new Set(keys).size).toBe(4);
  });

  test.each([2 ** 53, 1.5, Number.NaN])("numeric id %p is refused, never rounded into another request", (rpcId) => {
    expect(requestKeyOf({ laneId, connEpoch: 1, rpcId })).toEqual({
      ok: false,
      refusal: { code: "protocol_error", reason: "unsafe_request_id" },
    });
  });

  test("two requests for one item get two keys; a redelivered record keeps its key and source", async () => {
    const agent = script("one-item", [
      emit("session/started", { sessionId: "s1" }),
      emitRequest(1, "request/approval", { itemId: "i1", action: "exec" }),
      emitRequest("1", "request/approval", { itemId: "i1", action: "network" }),
      redeliver(2),
      expectDecision(1, "decline"),
    ]);
    const run = await startRun("in-process", agent);
    await run.log.until(
      (event) =>
        event.type === "request.opened" && run.log.types().filter((type) => type === "request.opened").length === 3,
    );
    const opened = run.log.events.filter((event) => event.type === "request.opened");
    expect(opened.map((event) => event.itemId)).toEqual(["i1", "i1", "i1"]);
    expect(opened[0]?.requestKey).not.toBe(opened[1]?.requestKey);
    expect(opened[2]?.requestKey).toBe(opened[0]?.requestKey);
    expect(opened[2]?.source).toEqual(opened[0]?.source);
    expect(run.session.snapshot().openRequests).toHaveLength(2);
    const key = await requestKeyOfNext(run, "request.opened");
    const answered = await run.session.respond(
      { requestKey: key, kind: "decision", decision: "decline" },
      run.answerCtx(key),
    );
    expect(answered.ok).toBe(true);
    expect(run.writes.frames()).toEqual([{ id: 1, result: { decision: "decline" } }]);
  });

  test("a redelivered record of an already-resolved request does not reopen it", async () => {
    const agent = script("redeliver-resolved", [
      emit("session/started", { sessionId: "s1" }),
      emitRequest(1, "request/approval", { itemId: "i1", action: "exec" }),
      emit("request/resolved", { requestId: 1 }),
      redeliver(2),
    ]);
    const run = await startRun("in-process", agent);
    await run.log.until(
      (event) =>
        event.type === "request.opened" && run.log.types().filter((type) => type === "request.opened").length === 2,
    );
    expect(run.log.types().filter((type) => type === "request.opened")).toHaveLength(2);
    expect(run.session.snapshot().openRequests).toEqual([]);
    const key = await requestKeyOfNext(run, "request.opened");
    const late = await run.session.respond(
      { requestKey: key, kind: "decision", decision: "accept" },
      run.answerCtx(key),
    );
    expect(late).toMatchObject({ ok: false, refusal: { code: "invalid_origin", reason: "request_cleared" } });
    expect(run.writes.writes).toHaveLength(0);
  });

  test("an answer for another epoch's request is refused with its key and writes nothing", async () => {
    const run = await startRun("in-process", script("epoch", [emit("session/started", { sessionId: "s1" })]));
    const stale = keyOf({ laneId: run.identity.laneId, connEpoch: 2, rpcId: 0 });
    const result = await run.session.respond(
      { requestKey: stale, kind: "decision", decision: "accept" },
      run.answerCtx(stale),
    );
    expect(result).toEqual({
      ok: false,
      refusal: { code: "invalid_origin", reason: "epoch_mismatch", requestKey: stale },
    });
    expect(run.writes.writes).toHaveLength(0);
  });
});

const offered = script("offered", [
  emit("session/started", { sessionId: "s1" }),
  emitRequest(3, "request/approval", { action: "exec", availableDecisions: ["accept"] }),
  expectDecision(3, "accept"),
]);
const decide = (key: RequestKey) => ({ requestKey: key, kind: "decision", decision: "accept" }) as const;

describe("INV-CONTRACT-002 every refused answer keeps its request key", () => {
  test.each<[string, (run: Run, key: RequestKey) => EffectContext, string]>([
    ["context of another epoch", (run, key) => ({ ...run.answerCtx(key), connEpoch: 2 }), "epoch_mismatch"],
    [
      "context of another generation",
      (run, key) =>
        run.ctx({ attempt: { ...run.ctx().attempt, generation: 2 }, preconditions: run.answerCtx(key).preconditions }),
      "generation_mismatch",
    ],
    [
      "no approval state precondition",
      (run, key) =>
        run.ctx({ preconditions: { controlVersion: 1, attemptGeneration: 1, mandateVersion: 1, requestKey: key } }),
      "request_state_mismatch",
    ],
    [
      "approval not in sending",
      (run, key) => run.ctx({ preconditions: { ...run.answerCtx(key).preconditions, approvalState: "pending" } }),
      "request_state_mismatch",
    ],
  ])("%s", async (_name, ctxOf, reason) => {
    const run = await startRun("in-process", offered);
    const key = await requestKeyOfNext(run, "request.opened");
    const result = await run.session.respond(decide(key), ctxOf(run, key));
    expect(result).toEqual({ ok: false, refusal: { code: "invalid_origin", reason, requestKey: key } });
    expect(run.writes.writes).toHaveLength(0);
  });

  test("a gate refusal and a closed session keep the key too", async () => {
    const writes = new RecordingWritePort().queue({ written: false, reason: "superseded" });
    const run = await startRun("in-process", offered, { writes });
    const key = await requestKeyOfNext(run, "request.opened");
    expect(await run.session.respond(decide(key), run.answerCtx(key))).toMatchObject({
      refusal: { reason: "superseded", requestKey: key },
    });
    await run.session.close();
    expect(await run.session.respond(decide(key), run.answerCtx(key))).toMatchObject({
      refusal: { reason: "closed", requestKey: key },
    });
  });
});

describe("INV-CONTRACT-002 events are observations with lossless identity", () => {
  test("the contract has exactly the fifteen variants of the design's event table", () => {
    expect(EVENT_TYPES).toEqual([
      "session.started",
      "session.resumed",
      "turn.started",
      "message.delta",
      "message.completed",
      "item.started",
      "item.completed",
      "request.opened",
      "request.resolved",
      "question.asked",
      "plan.updated",
      "usage",
      "turn.completed",
      "session.error",
      "process.exited",
    ]);
  });

  test("no agent message self-reports completion: no task state, turn and item completion stay separate", async () => {
    const run = await runScenario("in-process", scenario("lifecycle"));
    const types = run.log.types();
    expect(types.every((type) => (EVENT_TYPES as readonly string[]).includes(type))).toBe(true);
    expect(JSON.stringify(run.log.events)).not.toMatch(/"task\.|"accepted"|"done"/);
    expect(types.filter((type) => type === "item.completed")).toHaveLength(1);
    expect(types.indexOf("item.completed")).toBeLessThan(types.indexOf("turn.completed"));
    const claim = run.log.events.find((event) => event.type === "message.completed" && event.text.includes("accepted"));
    expect(claim?.type).toBe("message.completed");
  });

  test("message, item, turn and request identities stay distinct fields", async () => {
    const run = await runScenario("in-process", scenario("lifecycle"));
    const pick = (type: EventType) => run.log.events.find((event) => event.type === type);
    expect(pick("message.delta")).toMatchObject({ messageId: "m1", turnId: "t1" });
    expect(pick("item.started")).toMatchObject({ itemId: "i1", turnId: "t1", kind: "command" });
    expect(pick("request.opened")).toMatchObject({ itemId: "i1", turnId: "t1", request: { rpcId: 0 } });
    expect(pick("usage")).toMatchObject({ counters: { inputTokens: 10, outputTokens: 5 } });
    expect(pick("usage")).not.toHaveProperty("counters.totalTokens");
    const offsets = run.log.events.flatMap((event) =>
      event.source.kind === "journal" ? [event.source.journalOffset] : [],
    );
    expect(offsets).toEqual(offsets.toSorted((a, b) => a - b));
  });

  test.each([
    ["declined", "declined"],
    ["failed", "failed"],
    ["weird", "unknown"],
  ])("item status %s stays %s, never completed", async (vendor, normalized) => {
    const run = await startRun(
      "in-process",
      script("status", [emit("item/completed", { itemId: "i1", turnId: "t1", status: vendor })]),
    );
    await run.log.until("item.completed");
    expect(run.log.events[0]).toMatchObject({ type: "item.completed", status: normalized, vendorStatus: vendor });
  });
});
