import { s, SendPreconditions, type RequestKey } from "@talktalk/protocol";

import type { SessionIdentity, AgentDecision } from "../../../adapters/contract.ts";
import { jsonFields } from "../../../attention/records.ts";
import { MANDATE_VERSION_PRECONDITION } from "../../../authz/register.ts";
import type { Registry } from "../../../store/registry.ts";
import type { ReadContext, RecordRow, StateRow } from "../../../store/types.ts";
import { currentTask, REQUEST } from "../requests/intake.ts";

export const sessionSchema = s.object({
  taskId: s.id("task"),
  attemptId: s.id("attempt"),
  generation: s.int({ min: 1 }),
  instanceId: s.id("agent"),
  laneId: s.id("lane"),
  connEpoch: s.int({ min: 1 }),
});
export function identity(row: { fields: unknown }): SessionIdentity {
  const result = sessionSchema.decode(row.fields);
  if (!result.ok) throw Error("invalid request identity");
  return result.value;
}
export const ANSWER = "relay.answer";
// Replacing this id would disconnect the original write from late journal confirmation.
export function hasUnknownAnswer(ctx: ReadContext, request: RecordRow) {
  const id = request.fields["effectId"];
  return typeof id === "string" && ctx.outbox(id)?.status === "unknown";
}

export function registerGate(registry: Registry) {
  registry.registerPrecondition("relay.effect", (ctx, key, id) =>
    ctx.record(REQUEST, key)?.fields["effectId"] === id ? { ok: true } : { ok: false, detail: "effect replaced" },
  );
  registry.registerPrecondition("relay.current", (ctx, key, expected) => {
    const row = ctx.record(REQUEST, key),
      conditions = SendPreconditions.decode(expected);
    if (row && conditions.ok && conditions.value.requestKey === key && row.fields["state"] === "open") {
      const task = currentTask(ctx, identity(row));
      if (
        task &&
        conditions.value.attemptGeneration === task.fields["generation"] &&
        conditions.value.controlVersion === task.fields["controlVersion"]
      ) {
        const approval = row.fields["approvalId"];
        if (
          approval === undefined
            ? conditions.value.approvalState === undefined
            : typeof approval === "string" && ctx.get("approval", approval)?.state === conditions.value.approvalState
        )
          return { ok: true };
      }
    }
    return { ok: false, detail: "origin closed" };
  });
}
export function queue(
  ctx: ReadContext,
  task: StateRow,
  o: SessionIdentity,
  key: RequestKey,
  version: number,
  decision: AgentDecision,
  decider: string,
  approvalId?: string,
  approvalState: "sending" | "expired" = "sending",
) {
  const id = ctx.newId("effect");
  const conditions = jsonFields({
    controlVersion: task.fields["controlVersion"],
    attemptGeneration: o.generation,
    mandateVersion: version,
    requestKey: key,
    approvalState: approvalId ? approvalState : undefined,
  });
  return {
    id,
    type: ANSWER,
    subject: approvalId ?? key,
    serialKey: "attempt:" + o.attemptId,
    dedupeKey: "reply:" + id,
    payload: jsonFields({ origin: o, conditions, decider, answer: { requestKey: key, kind: "decision", decision } }),
    preconditions: [
      { kind: "relay.current", ref: key, expected: conditions },
      { kind: MANDATE_VERSION_PRECONDITION, ref: o.taskId, expected: version },
      { kind: "relay.effect", ref: key, expected: id },
    ],
  };
}
