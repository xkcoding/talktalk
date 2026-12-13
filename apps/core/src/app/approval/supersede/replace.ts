import type { EventOf } from "../../../adapters/contract.ts";
import { CANDIDATE_KIND, readCandidate } from "../../../attention/candidate-records.ts";
import { itemUpdate } from "../../../attention/dedupe.ts";
import { ITEM_KIND, jsonFields, readItem } from "../../../attention/records.ts";
import type { ReadContext, RecordOp, Writes, Change } from "../../../store/types.ts";
import { updateRequest, resume } from "../ack/journal.ts";
import { move } from "../answer/handle.ts";
import { REQUEST } from "../requests/intake.ts";

export function replace(ctx: ReadContext, event: EventOf<"request.opened">, next: Writes): Writes {
  if (!event.itemId) return next;
  const prior = ctx
    .records(REQUEST)
    .find(
      (r) =>
        r.fields["attemptId"] === event.origin.attemptId &&
        r.fields["itemId"] === event.itemId &&
        r.fields["state"] === "open" &&
        typeof r.fields["approvalId"] === "string" &&
        ctx.get("approval", r.fields["approvalId"])?.state === "pending",
    );
  const oldId = prior?.fields["approvalId"];
  if (!prior || typeof oldId !== "string") return next;
  const old = ctx.get("approval", oldId),
    itemId = old?.fields["attentionId"];
  const link = typeof itemId === "string" ? ctx.record(ITEM_KIND, itemId) : undefined;
  if (!old || !link) throw Error("missing prior approval item");
  const changes: Change[] = [move(old, "superseded", "code:relay.newer", "newer")];
  const records: RecordOp[] = [
    updateRequest(prior, { state: "resolved", reason: "newer", resolvedAt: ctx.at }, "code:relay.newer"),
  ];
  const replacement = next.changes?.find((c) => c.entity === "approval");
  for (const c of next.changes ?? [])
    changes.push(
      c.op === "insert" && c.entity === "approval" ? { ...c, fields: { ...c.fields, attentionId: link.id } } : c,
    );
  for (const op of next.records ?? []) {
    if (op.kind !== ITEM_KIND || op.op !== "insert" || !op.fields) {
      records.push(op);
      continue;
    }
    const item = readItem({ kind: ITEM_KIND, id: op.id, version: 1, asOf: ctx.at, fields: op.fields });
    records.push(itemUpdate(link, { ...item, id: readItem(link).id }));
  }
  const candidate = ctx.record(CANDIDATE_KIND, "item:" + link.id + ":request");
  if (candidate && replacement) {
    records.push({
      op: "update",
      kind: CANDIDATE_KIND,
      id: candidate.id,
      expectedVersion: candidate.version,
      fields: jsonFields({ candidate: { ...readCandidate(candidate), id: replacement.id, since: ctx.at } }),
      decider: "code:relay.newer",
    });
  }
  if (!replacement) resume(ctx, event.origin, changes);
  return {
    ...next,
    changes,
    records,
    timers: [...(next.timers ?? []), ...(ctx.timer(old.id)?.armed ? [{ op: "disarm" as const, id: old.id }] : [])],
  };
}
