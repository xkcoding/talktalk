import { fields, isRequestKey, s, SendPreconditions } from "@talktalk/protocol";

import type { LaneEndpoint } from "../../../lanes/endpoint/endpoint.ts";
import type { Registry } from "../../../store/registry.ts";
import { entityTableSql, recordTableSql } from "../../../store/schema.ts";
import type { ReadContext, Change, OutboxRow, Writes } from "../../../store/types.ts";
import { failed } from "../answer/move.ts";
import { identity, sessionSchema } from "../decide/gate.ts";
import { currentTask, REQUEST } from "../requests/intake.ts";
import { TT, WAIT, routeParts, resumeQuestions, settle } from "./routes.ts";
export function failQuestions(ctx: ReadContext, row: OutboxRow, reason: string): Writes {
  const r = row.subject ? ctx.record(row.type === TT ? WAIT : REQUEST, row.subject) : undefined;
  if (!r || r.fields["effectId"] !== row.id) return {};
  const ids = new Set(routeParts(r).map((p) => p.questionId));
  return {
    changes: [...ids].flatMap((id) => {
      const q = ctx.get("question", id);
      return q?.state === "sending" ? [failed(q, reason)] : [];
    }),
  };
}
export function registerQuestions(registry: Registry, endpoint: Pick<LaneEndpoint, "deliver">) {
  registry.registerMigrations("questions", [
    { version: 1, sql: entityTableSql("questions") + recordTableSql("question_waiters") },
  ]);
  registry.registerEntity({ entity: "question", table: "questions", topic: "questions" });
  registry.registerRecordKind({ kind: WAIT, table: "question_waiters" });
  registry.registerPrecondition("relay.question", (ctx, key, expected) => {
    const parsed = s.object({ id: s.id("effect"), conditions: SendPreconditions }).decode(expected);
    const r = ctx.record(isRequestKey(key) ? REQUEST : WAIT, key);
    if (r && parsed.ok && r.fields["state"] === "open" && parsed.value.id === r.fields["effectId"]) {
      const task = currentTask(ctx, identity(r)),
        c = parsed.value.conditions;
      const parts = routeParts(r);
      if (
        task &&
        task.fields["controlVersion"] === c.controlVersion &&
        task.fields["generation"] === c.attemptGeneration &&
        c.questionState === "sending" &&
        c.requestKey === r.fields["requestKey"] &&
        parts.length &&
        parts.every((p) => {
          const q = ctx.get("question", p.questionId);
          return (
            q && (q.state === "sending" || q.state === "answered") && q.fields["attemptId"] === task.fields["attemptId"]
          );
        })
      )
        return { ok: true };
    }
    return { ok: false, detail: "question closed" };
  });
  registry.registerEffect({
    type: TT,
    class: "idempotent",
    deadlineMs: 15000,
    onUnknown: (ctx, row) => failQuestions(ctx, row, "tt_lost"),
    onResult(ctx, row, result) {
      if (result.kind !== "completed") {
        const unknown = result.kind === "failed" && result.error === "outcome_unknown";
        return failQuestions(ctx, row, unknown ? "tt_unknown" : "tt_failed");
      }
      const r = row.subject ? ctx.record(WAIT, row.subject) : undefined;
      if (!r || r.fields["state"] !== "open" || r.fields["effectId"] !== row.id) return {};
      const changes: Change[] = [];
      settle(ctx, r, false, changes, "code:relay.tt");
      resumeQuestions(ctx, identity(r), changes);
      return {
        changes,
        records: [
          {
            op: "update",
            kind: WAIT,
            id: r.id,
            expectedVersion: r.version,
            fields: { state: "resolved", delivery: result.value ?? null },
            decider: "code:relay.tt",
          },
        ],
      };
    },
  });
  registry.registerExecutor(TT, async (effect) => {
    const p = s
      .object({ origin: sessionSchema, callId: s.id("call"), value: fields.answerValue })
      .decode(effect.payload);
    if (!p.ok) return { kind: "failed" };
    const delivery = await endpoint.deliver(p.value.origin.laneId, p.value.callId, {
      ok: true,
      value: { answer: p.value.value },
    });
    switch (delivery) {
      case "delivered":
      case "no_waiter":
        return { kind: "completed", value: delivery };
      case "no_lane_host":
        return { kind: "failed" };
      case "outcome_unknown":
        // An ambiguous idempotent effect would run again without an owner resend.
        return { kind: "failed", error: delivery };
      default:
        delivery satisfies never;
        return { kind: "failed", error: "outcome_unknown" };
    }
  });
}
