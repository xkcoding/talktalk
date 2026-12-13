import { isRequestKey, type CommandId, type ApprovalId } from "@talktalk/protocol";

import { sameSession } from "../../../adapters/codex/request-state.ts";
import type { AgentSession, SessionIdentity } from "../../../adapters/contract.ts";
import { mandateOf } from "../../../authz/mandate/persist.ts";
import { failure } from "../../../store/errors.ts";
import type { Registry } from "../../../store/registry.ts";
import type { Store } from "../../../store/store.ts";
import type { ReadContext, Writes, OutboxRow } from "../../../store/types.ts";
import { updateRequest } from "../ack/journal.ts";
import { deliver, mapDecision } from "../answer/mapping.ts";
import { move, failed } from "../answer/move.ts";
import { ANSWER, identity, queue, sessionSchema } from "../decide/gate.ts";
import { failQuestions } from "../questions/register.ts";
import { REQUEST, currentTask } from "../requests/intake.ts";

export type Connection = (
  origin: SessionIdentity,
) => Pick<AgentSession, "identity" | "respond" | "snapshot"> | undefined;
export function lost(ctx: ReadContext, o: SessionIdentity): Writes {
  return {
    changes: [...ctx.list("approval"), ...ctx.list("question")]
      .filter((a) => a.state === "sending" && sameSession(identity(a), o))
      .map((a) => failed(a, "disconnected")),
  };
}
export function failEffect(ctx: ReadContext, row: OutboxRow, reason: string): Writes {
  if (isRequestKey(row.subject) && ctx.record(REQUEST, row.subject)?.fields["parts"])
    return failQuestions(ctx, row, reason);
  const approval = row.subject ? ctx.get("approval", row.subject) : undefined;
  if (!approval)
    return {
      audit: [
        {
          entity: "relay",
          id: row.id,
          to: "delivery_failed",
          decider: "code:relay." + reason,
          refs: { action: row.subject ? (ctx.record(REQUEST, row.subject)?.fields["normalized"] ?? null) : null },
        },
      ],
    };
  const key = approval.fields["requestKey"];
  if (approval.state !== "sending" || !isRequestKey(key) || ctx.record(REQUEST, key)?.fields["effectId"] !== row.id)
    return {};
  return { changes: [failed(approval, reason)] };
}
export function registerDelivery(registry: Registry, connection: Connection) {
  registry.registerEffect({
    type: ANSWER,
    class: "once",
    deadlineMs: 15000,
    onResult: (ctx, row, result) => (result.kind === "failed" ? failEffect(ctx, row, "write_failed") : {}),
    onUnknown: (ctx, row) => (row.reason === "crash" ? {} : failEffect(ctx, row, "unknown")),
  });
  registry.registerExecutor(ANSWER, async (effect) => {
    const origin = sessionSchema.decode(
      typeof effect.payload === "object" && effect.payload && "origin" in effect.payload
        ? effect.payload["origin"]
        : null,
    );
    return deliver(effect, origin.ok ? connection(origin.value) : undefined);
  });
}
export function resend(
  store: Store,
  commandId: CommandId,
  actor: string,
  approvalId: ApprovalId,
  connection: Connection,
) {
  return store.commit({ commandId, name: "approval.resend", actor, args: { approvalId } }, (ctx) => {
    if (actor !== "owner") return { reject: failure("not_permitted", "Only the owner may resend") };
    const stale = { reject: failure("stale_origin", "请求已失效，请打开工作区或重新派发任务。") };
    const a = ctx.get("approval", approvalId);
    if (!a || a.state !== "delivery_failed") return stale;
    const o = identity(a),
      task = currentTask(ctx, o),
      mandate = mandateOf(task),
      key = a.fields["requestKey"];
    if (!task || !mandate || !isRequestKey(key)) return stale;
    const session = connection(o),
      record = ctx.record(REQUEST, key);
    if (
      !session ||
      !sameSession(session.identity, o) ||
      !session.snapshot().openRequests.includes(key) ||
      !record ||
      record.fields["state"] !== "open" ||
      record.fields["approvalId"] !== approvalId
    )
      return stale;
    const decision = mapDecision(a.fields["decision"], record.fields["availableDecisions"]);
    if (!decision) return stale;
    const effect = queue(ctx, task, o, key, mandate.version, decision, approvalId);
    return {
      result: {},
      changes: [move(a, "sending", "owner")],
      records: [updateRequest(record, { effectId: effect.id }, "owner")],
      effects: [effect],
    };
  });
}
