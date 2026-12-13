import { registerCandidates, CANDIDATE_KIND, readCandidate } from "../../../attention/candidate-records.ts";
import { attentionStates } from "../../../attention/catalogue.ts";
import { itemUpdate } from "../../../attention/dedupe.ts";
import { reduceItem } from "../../../attention/item.ts";
import { registerAttentionObserver } from "../../../attention/observer.ts";
import { registerItems, jsonFields, ITEM_KIND, readItem } from "../../../attention/records.ts";
import type { Redactor } from "../../../secrets/redaction.ts";
import type { Registry } from "../../../store/registry.ts";
import type { RecordOp } from "../../../store/types.ts";

// Compose C10 once. Relay items have agent-specific offers and request identity. Their task
// mirrors must never create a second item or notification for the same underlying question.
export function registerInbox(registry: Registry, redactor: Redactor) {
  registerItems(registry);
  registerCandidates(registry);
  const generic = attentionStates
    .filter(
      (s) =>
        s.entity !== "approval" && s.entity !== "question" && !(s.entity === "task" && s.state === "waiting_approval"),
    )
    .map((s) => {
      if (s.entity !== "task" || s.state !== "blocked" || typeof s.notify === "string") return s;
      return Object.assign({}, s, {
        notify: { ...s.notify, onlyReasons: (s.notify.onlyReasons ?? []).filter((r) => r !== "owner_input") },
      });
    });
  registerAttentionObserver(registry, redactor, generic);
  registry.registerTransitionObserver("relay.inbox", (ctx, t) => {
    if ((t.entity !== "approval" && t.entity !== "question") || !t.to || t.from === t.to) return {};
    const records: RecordOp[] = [];
    for (const record of ctx.records(ITEM_KIND)) {
      const item = readItem(record);
      if (item.subject.entity !== t.entity || item.subject.id !== t.id) continue;
      const ended = t.decider === "code:relay.task_ended";
      if (t.to !== "pending") {
        const next = reduceItem(
          item,
          t.to === "sending"
            ? { type: "answer", at: ctx.at }
            : t.to === "delivery_failed" && !ended
              ? { type: "delivery_failed", at: ctx.at, reason: "agent_disconnected" }
              : {
                  type: "origin_closed",
                  at: ctx.at,
                  state: t.to,
                  resolvedByOwner: ["allowed_once", "allowed_for_task", "denied", "answered"].includes(t.to),
                  ...(t.reason ? { reason: t.reason } : {}),
                },
        );
        if (next !== item) {
          const occupied =
            next.kind === "question" &&
            next.state === "open" &&
            ctx
              .records(ITEM_KIND)
              .map(readItem)
              .some((other) => {
                if (other.id === next.id || other.dedupeKey !== next.dedupeKey) return false;
                // All observers see the same pre-update item snapshot. When a
                // disconnect fails siblings together, elect one queue entry.
                return (
                  other.state === "open" ||
                  (other.id > next.id &&
                    other.displayState === "sending" &&
                    ctx.get("question", other.subject.id)?.state === "delivery_failed")
                );
              });
          records.push(itemUpdate(record, occupied ? { ...next, state: "answered" } : next));
        }
      }
      if (t.to === "pending" || (t.to === "delivery_failed" && !ended)) {
        const key = "item:" + item.id + ":" + (t.to === "pending" ? "request" : "failure:" + t.version);
        if (!ctx.record(CANDIDATE_KIND, key))
          records.push({
            op: "insert",
            kind: CANDIDATE_KIND,
            id: key,
            fields: jsonFields({
              candidate: {
                key,
                entity: t.entity,
                id: t.id,
                state: t.to,
                since: ctx.at,
                reason: t.reason ?? undefined,
                displayName: item.context.changeId,
                status: "pending",
                attempts: 0,
                epoch: 0,
                leaseUntil: 0,
              },
            }),
            decider: "rule:relay.notify",
          });
      }
    }
    for (const record of ctx.records(CANDIDATE_KIND)) {
      const c = readCandidate(record);
      if (
        c.entity === t.entity &&
        c.id === t.id &&
        c.state !== t.to &&
        ["pending", "claimed", "suppressed", "exhausted"].includes(c.status)
      )
        records.push({
          op: "update",
          kind: CANDIDATE_KIND,
          id: record.id,
          expectedVersion: record.version,
          fields: jsonFields({ candidate: { ...c, status: "expired", leaseUntil: 0 } }),
          decider: "rule:relay.expire",
        });
    }
    return { records };
  });
}
