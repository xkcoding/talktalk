// Conformance families for request identity and settlement: id types and epochs in the key, the
// request key kept on refused answers, idempotent redelivery of a resolved request, and an answer
// whose write outcome is unknown (ambiguous, never resent).
import type { RequestKey } from "../../../../packages/protocol/src/index.ts";
import type { AgentSession, EventOf } from "./contract.ts";
import { outcome, type Scenario } from "./families.ts";
import { requestKeyOfNext, type Run } from "./scenarios.ts";
import { delay, emit, emitRequest, expectDecision, redeliver, script } from "./script.ts";

const started = emit("session/started", { sessionId: "s1" });
const accept = (run: Run<AgentSession>, requestKey: RequestKey) =>
  run.record(run.session.respond({ requestKey, kind: "decision", decision: "accept" }, run.answerCtx(requestKey)));
const opened = (run: Run<AgentSession>): EventOf<"request.opened">[] =>
  run.log.events.filter((event): event is EventOf<"request.opened"> => event.type === "request.opened");
/** Every refused answer must name its request. */
const refusalsKeepKey = (run: Run<AgentSession>): string[] =>
  run.results.some((result) => !result.ok && result.refusal.requestKey === undefined)
    ? ["a refused answer lost its request key"]
    : [];

export const IDENTITY_SCENARIOS: readonly Scenario[] = [
  {
    family: "request-identity",
    connEpoch: 2,
    script: script("request-identity", [
      started,
      emitRequest(0, "request/approval", { itemId: "i1", action: "exec" }),
      emitRequest("0", "request/approval", { itemId: "i1", action: "exec" }),
      expectDecision("0", "accept"),
    ]),
    async drive(run) {
      await run.log.until((event) => event.type === "request.opened" && event.request.rpcId === "0");
      const stringKey = opened(run).find((event) => event.request.rpcId === "0")?.requestKey;
      if (stringKey !== undefined) await accept(run, stringKey);
      await run.session.close();
    },
    check: (run) => {
      const keys = opened(run).map((event) => event.requestKey);
      const epochs = opened(run).map((event) => event.request.connEpoch);
      return [
        ...(new Set(keys).size === 2 ? [] : ['number 0 and string "0" share a request key']),
        ...(epochs.every((epoch) => epoch === run.identity.connEpoch) ? [] : ["a key ignores the connection epoch"]),
      ];
    },
    expect: {
      types: ["session.started", "request.opened", "request.opened", "process.exited"],
      results: ["ok"],
      written: 1,
    },
  },
  {
    family: "redelivered-resolved",
    script: script("redelivered-resolved", [
      started,
      emitRequest(1, "request/approval", { action: "exec" }),
      emit("request/resolved", { requestId: 1 }),
      redeliver(2),
    ]),
    async drive(run) {
      await run.log.until((event) => event.type === "request.opened" && opened(run).length === 2);
      await accept(run, await requestKeyOfNext(run, "request.opened"));
      await run.session.close();
    },
    check: (run) => [
      ...refusalsKeepKey(run),
      ...(run.session.snapshot().openRequests.length === 0 ? [] : ["a redelivered resolved request reopened"]),
    ],
    expect: {
      types: ["session.started", "request.opened", "request.resolved", "request.opened", "process.exited"],
      results: ["invalid_origin:request_cleared"],
      written: 0,
    },
  },
  {
    family: "write-outcome-unknown",
    writeOutcomes: ["throw"],
    script: script("write-outcome-unknown", [
      started,
      emitRequest(3, "request/approval", { action: "exec" }),
      delay(10),
      emit("request/resolved", { requestId: 3 }),
    ]),
    async drive(run) {
      const key = await requestKeyOfNext(run, "request.opened");
      await accept(run, key);
      await accept(run, key);
      await run.scheduler.whenPending();
      run.scheduler.advance(10);
      await run.log.until("request.resolved");
      await run.session.close();
    },
    check: (run) => {
      const resolved = run.log.events.find((event) => event.type === "request.resolved");
      return [
        ...refusalsKeepKey(run),
        ...(resolved?.type === "request.resolved" &&
        resolved.resolution === "ambiguous" &&
        resolved.delivery === undefined
          ? []
          : ["an unknown answer was not resolved as ambiguous without delivery evidence"]),
        ...(run.writes.attempts.length === 1
          ? []
          : [`the unknown answer was offered again: ${run.results.map(outcome).join(", ")}`]),
      ];
    },
    expect: {
      types: ["session.started", "request.opened", "request.resolved", "process.exited"],
      results: ["transport_lost:write_outcome_unknown", "invalid_origin:request_answered"],
      written: 0,
    },
  },
];
