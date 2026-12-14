import { sameSession } from "../../../adapters/codex/request-state.ts";
import type { EventOf, SessionIdentity } from "../../../adapters/contract.ts";
import type { JournalRecord } from "../../../lanes/journal/record.ts";
import { confirmedFact } from "../../../store/outbox-rules.ts";
import type { AuditEntry, Change, ReadContext, RecordOp, RecordRow, Writes } from "../../../store/types.ts";
import type { InternalWrites, OutboxSet } from "../../../store/writes.ts";
import { payload } from "../answer/mapping.ts";
import { move } from "../answer/move.ts";
import { ANSWER, identity } from "../decide/gate.ts";
import { settle, resumeQuestions } from "../questions/routes.ts";
import { currentTask, REQUEST } from "../requests/intake.ts";

export function updateRequest(
  row: RecordRow,
  fields: Extract<RecordOp, { op: "update" }>["fields"],
  decider = "agent",
): RecordOp {
  return {
    op: "update",
    kind: REQUEST,
    id: row.id,
    expectedVersion: row.version,
    fields,
    decider,
    refs: {
      action: row.fields["normalized"] ?? row.fields["parts"] ?? null,
      outcome: fields["reason"] ?? fields["state"] ?? "update",
    },
  };
}
// Both ids can explain journal evidence. Only effectId can authorize a send.
export function answerEffectIds(row: RecordRow) {
  const current = row.fields["effectId"],
    automatic = row.fields["automaticFailure"];
  return [current, automatic === current ? undefined : automatic].filter((id): id is string => typeof id === "string");
}

type Out = Pick<Extract<JournalRecord, { dir: "out" }>, "offset" | "connEpoch" | "outboxId" | "claimEpoch">;
// Called in offset order by the lane journal consumer. Neither send intent nor local acceptance proves a write.
export function written(ctx: ReadContext, o: SessionIdentity, out: Out): Writes {
  const effect = ctx.outbox(out.outboxId);
  if (
    effect?.type !== ANSWER ||
    out.connEpoch !== o.connEpoch ||
    !currentTask(ctx, o) ||
    !["in_flight", "done", "unknown"].includes(effect.status) ||
    effect.claimEpoch !== out.claimEpoch + (effect.status === "unknown" ? 1 : 0)
  )
    return {};
  const request = ctx.records(REQUEST).find((r) => answerEffectIds(r).includes(effect.id));
  if (
    !request ||
    !sameSession(identity(request), o) ||
    request.fields["state"] !== "open" ||
    Number(request.fields["offset"]) >= out.offset
  )
    return {};
  let automatic;
  if (request.fields["automaticFailure"] === effect.id) {
    const decoded = payload.decode(effect.payload);
    if (!decoded.ok || !sameSession(decoded.value.origin, o)) return {};
    const { answer, decider } = decoded.value;
    if (answer.kind !== "decision" || answer.requestKey !== request.id) return {};
    automatic = { decision: answer.decision, answeredBy: decider };
  }
  return {
    records: [
      updateRequest(
        request,
        {
          ...automatic,
          state: "answered",
          answeredOutboxId: out.outboxId,
          claimEpoch: out.claimEpoch,
          answeredAt: ctx.at,
          outOffset: out.offset,
        },
        "code:relay.out",
      ),
    ],
  };
}

const outcomes = new Map([
  ["allow_once", "allowed_once"],
  ["allow_for_task", "allowed_for_task"],
  ["deny", "denied"],
]);
export function resume(ctx: ReadContext, o: SessionIdentity, changes: Change[]) {
  const task = currentTask(ctx, o);
  if (
    !task ||
    task.state !== "waiting_approval" ||
    ctx
      .list("approval")
      .some(
        (a) =>
          a.fields["attemptId"] === o.attemptId &&
          ["pending", "sending", "delivery_failed"].includes(a.state) &&
          !changes.some((c) => c.entity === "approval" && c.id === a.id),
      )
  )
    return;
  changes.push({ ...move(task, "running", "code:relay.resume"), fields: { requestKey: undefined } });
}

export function observe(ctx: ReadContext, event: EventOf<"request.resolved" | "item.completed">): InternalWrites {
  const o = event.origin,
    source = event.source;
  if (
    event.historical ||
    source.kind !== "journal" ||
    source.connEpoch !== o.connEpoch ||
    source.laneId !== o.laneId ||
    !currentTask(ctx, o)
  )
    return {};
  const outbox: OutboxSet[] = [];
  const records: RecordOp[] = [],
    changes: Change[] = [],
    audit: AuditEntry[] = [];
  for (const r of ctx.records(REQUEST)) {
    const f = r.fields;
    if (!sameSession(identity(r), o) || source.journalOffset <= Number(f["offset"])) continue;
    if (
      event.type === "request.resolved"
        ? event.requestKey !== r.id
        : event.itemId !== f["itemId"] || event.turnId !== f["turnId"]
    )
      continue;
    const status = event.type === "item.completed" ? event.status : undefined;
    const detail = status && !f["itemStatus"] ? { itemStatus: status } : undefined;
    if (detail)
      audit.push({ entity: "trace", id: o.taskId, to: status ?? null, decider: "agent", refs: { requestKey: r.id } });
    const before = typeof f["outOffset"] === "number" && f["outOffset"] < source.journalOffset;
    if (f["state"] === "resolved" || (!before && event.type !== "request.resolved")) {
      if (detail) records.push(updateRequest(r, detail));
      continue;
    }
    records.push(
      updateRequest(r, { ...detail, state: "resolved", resolvedAt: ctx.at, resolvedOffset: source.journalOffset }),
    );
    // A resolved frame without a preceding write proves a clear. Silence at
    // the deadline alone proves neither case. Never schedule another effect.
    for (const id of answerEffectIds(r)) {
      const effect = ctx.outbox(id);
      if (effect?.type !== ANSWER || effect.status !== "unknown") continue;
      const wrote = before && effect.id === f["answeredOutboxId"];
      if (wrote && Number(f["claimEpoch"]) + 1 !== effect.claimEpoch) continue;
      outbox.push(confirmedFact(effect, wrote ? "done" : "failed", wrote ? "journal:out" : "journal:no_write"));
    }
    if (f["parts"]) {
      settle(ctx, r, !before, changes);
      continue;
    }
    const id = f["approvalId"];
    const automaticAck =
      before && typeof f["automaticFailure"] === "string" && f["automaticFailure"] === f["answeredOutboxId"];
    if (!id || automaticAck)
      audit.push({
        entity: "relay",
        id: r.id,
        to: before ? "acknowledged" : "cleared",
        decider: "agent",
        refs: {
          action: f["normalized"] ?? null,
          ...(automaticAck
            ? {
                effectId: f["answeredOutboxId"],
                decision: f["decision"],
                decidedBy: f["answeredBy"],
              }
            : {}),
        },
      });
    const approval = typeof id === "string" ? ctx.get("approval", id) : undefined;
    if (automaticAck && approval && ["pending", "sending", "delivery_failed"].includes(approval.state)) {
      // The fallback can be pending or already sending a different owner choice.
      // A pending card retires without attributing a decision to the owner.
      const allowed = f["decision"] === "accept";
      const automaticOutcome = allowed ? "allowed_once" : "denied";
      const pending = approval.state === "pending";
      changes.push({
        ...move(approval, pending ? "superseded" : automaticOutcome, "agent", pending ? "cleared" : null),
        fields: {
          ownerDecision: approval.fields["decision"] ?? null,
          decision: allowed ? "allow_once" : "deny",
          decidedBy: f["answeredBy"],
          automaticOutcome,
        },
      });
    } else if (!before) {
      if (approval && ["pending", "sending", "delivery_failed"].includes(approval.state))
        changes.push(move(approval, "superseded", "agent", "cleared"));
    } else if (approval?.state === "sending" || approval?.state === "delivery_failed") {
      const outcome = outcomes.get(typeof approval.fields["decision"] === "string" ? approval.fields["decision"] : "");
      if (!outcome) throw Error("sending without owner decision");
      changes.push(move(approval, outcome, "agent"));
    }
  }
  if (changes.length) {
    resume(ctx, o, changes);
    resumeQuestions(ctx, o, changes);
  }
  const timers = changes
    .filter((c) => c.entity === "approval" && ctx.timer(c.id)?.armed)
    .map((c) => ({ op: "disarm" as const, id: c.id }));
  return { records, changes, audit, timers, outbox };
}
