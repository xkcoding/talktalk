import type { SessionIdentity } from "../../../adapters/contract.ts";
import { itemUpdate } from "../../../attention/dedupe.ts";
import { reduceItem } from "../../../attention/item.ts";
import { ITEM_KIND, readItem } from "../../../attention/records.ts";
import type { ReadContext, Change, TimerOp, RecordOp, Writes } from "../../../store/types.ts";
import { updateRequest } from "../ack/journal.ts";
import { move } from "../answer/move.ts";
import { WAIT } from "../questions/routes.ts";
import { REQUEST } from "../requests/intake.ts";

// Include these writes in dispatch's terminal transaction. C1 applies supersede before enqueue.
export function endAttempt(ctx: ReadContext, o: SessionIdentity, cancel = false): Writes {
  const serialKey = "attempt:" + o.attemptId,
    decider = "code:relay.task_ended";
  const changes: Change[] = [],
    timers: TimerOp[] = [],
    records: RecordOp[] = [];
  for (const r of ctx.records(REQUEST)) {
    const f = r.fields;
    if (
      f["attemptId"] !== o.attemptId ||
      f["generation"] !== o.generation ||
      f["taskId"] !== o.taskId ||
      f["laneId"] !== o.laneId ||
      f["state"] === "resolved"
    )
      continue;
    records.push(updateRequest(r, { state: "resolved", resolvedAt: ctx.at, reason: "task_ended" }, decider));
    const id = f["approvalId"];
    const a = typeof id === "string" ? ctx.get("approval", id) : undefined;
    if (!a) continue;
    if (ctx.timer(a.id)?.armed) timers.push({ op: "disarm", id: a.id });
    const effect = f["effectId"],
      status = typeof effect === "string" ? ctx.outbox(effect)?.status : undefined;
    if (a.state === "sending" && status && ["in_flight", "unknown", "done", "failed"].includes(status)) {
      changes.push(move(a, "delivery_failed", decider, "agent_disconnected"));
    } else if (a.state === "pending" || a.state === "sending")
      changes.push(move(a, "superseded", decider, "task_ended"));
    else if (a.state === "delivery_failed") {
      const link = a.fields["attentionId"];
      const item = typeof link === "string" ? ctx.record(ITEM_KIND, link) : undefined;
      if (item)
        records.push(
          itemUpdate(
            item,
            reduceItem(readItem(item), {
              type: "origin_closed",
              at: ctx.at,
              state: "delivery_failed",
              resolvedByOwner: false,
              reason: "task_ended",
            }),
          ),
        );
    }
  }
  for (const r of ctx.records(WAIT))
    if (r.fields["attemptId"] === o.attemptId && r.fields["state"] === "open")
      records.push({
        op: "update",
        kind: WAIT,
        id: r.id,
        expectedVersion: r.version,
        fields: { state: "resolved", reason: "task_ended" },
        decider,
      });
  for (const q of ctx.list("question")) {
    if (q.fields["attemptId"] === o.attemptId && q.state === "delivery_failed") {
      const id = q.fields["attentionId"];
      const item = typeof id === "string" ? ctx.record(ITEM_KIND, id) : undefined;
      if (item)
        records.push(
          itemUpdate(
            item,
            reduceItem(readItem(item), {
              type: "origin_closed",
              at: ctx.at,
              state: "delivery_failed",
              resolvedByOwner: false,
              reason: "task_ended",
            }),
          ),
        );
    }
    if (q.fields["attemptId"] === o.attemptId && ["pending", "sending"].includes(q.state))
      changes.push(move(q, "superseded", decider, "task_ended"));
  }
  return {
    changes,
    records,
    timers,
    supersede: [{ serialKey, reason: cancel ? "cancelled" : "task_ended", decider }],
    effects: cancel
      ? [{ type: "agent.interrupt", payload: { ...o }, dedupeKey: "interrupt:" + o.attemptId, serialKey }]
      : [],
  };
}
export function lingering(ctx: ReadContext, attemptId: string) {
  return [
    ...[...ctx.list("approval"), ...ctx.list("question")]
      .filter((a) => a.fields["attemptId"] === attemptId && ["pending", "sending"].includes(a.state))
      .map((a) => a.id),
    ...ctx
      .records(ITEM_KIND)
      .map(readItem)
      .filter(
        (i) =>
          i.state === "open" &&
          "attemptId" in i.origin &&
          i.origin.attemptId === attemptId &&
          ["approval", "question"].includes(i.kind),
      )
      .map((i) => i.id),
  ];
}
