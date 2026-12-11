import { notificationKey, s } from "@talktalk/protocol";

import { Redactor } from "../secrets/redaction.ts";
import type { Registry, Transition } from "../store/registry.ts";
import type { ReadContext, RecordOp, StateRow, Writes } from "../store/types.ts";
import { CANDIDATE_KIND, readCandidate } from "./candidate-records.ts";
import { attentionStates, type AttentionState } from "./catalogue.ts";
import { classifyItem, sameSubject } from "./classify.ts";
import { itemUpdate, raiseItem } from "./dedupe.ts";
import { reduceItem } from "./item.ts";
import { ITEM_KIND, jsonFields, readItem } from "./records.ts";

/** Optional only until store-observer-field-updates lands; that store change makes it required. */
type ObservedTransition = Transition & { readonly fieldsChanged?: readonly string[] };
const prSchema = s.object({ ci: s.string({ max: 32 }) });
function shouldNotify(spec: AttentionState, row: StateRow): { notify: boolean; unknown: readonly string[] } {
  if (typeof spec.notify === "string") return { notify: spec.notify === "always", unknown: [] };
  const unknown = (spec.notify.onlyWhen ?? []).filter((predicate) => predicate !== "ci_green");
  const pr = prSchema.decode(row.fields["pr"]);
  return {
    notify:
      unknown.length > 0 ||
      (spec.notify.onlyReasons ?? []).includes(row.reason ?? "") ||
      ((spec.notify.onlyWhen ?? []).includes("ci_green") && pr.ok && pr.value.ci === "green"),
    unknown,
  };
}
function needsItem(spec: AttentionState, row: StateRow, notify: boolean): boolean {
  return (
    spec.kind === "needs_owner" ||
    spec.kind === "unknown" ||
    (row.entity === "task" && row.state === "blocked" && notify) ||
    (row.state === "delivery_failed" && (row.entity === "approval" || row.entity === "question")) ||
    (row.entity === "credential" && row.state === "invalid") ||
    (row.entity === "source" && row.state === "auth_expired")
  );
}

export function observeAttention(
  ctx: ReadContext,
  t: ObservedTransition,
  redactor: Redactor,
  states: readonly AttentionState[] = attentionStates,
): Writes {
  // A field-only PR observation matters even though from/to/reason are unchanged.
  if (t.from === t.to && t.fromReason === t.reason && !(t.fieldsChanged ?? []).includes("pr")) return {};
  const row = ctx.get(t.entity, t.id);
  const spec = states.find((entry) => entry.entity === t.entity && entry.state === t.to);
  const notification = row && spec ? shouldNotify(spec, row) : { notify: false, unknown: [] };
  const records: RecordOp[] = [];
  const audit: NonNullable<Writes["audit"]>[number][] = [];
  const wanted = row && spec && needsItem(spec, row, notification.notify);
  const related = ctx.records(ITEM_KIND).filter((record) => sameSubject(readItem(record), t.entity, t.id));
  let retained = false;
  for (const record of related) {
    const item = readItem(record);
    let next = item;
    if (row?.state === "delivery_failed" && item.state === "answered" && item.displayState === "sending") {
      next = reduceItem(item, { type: "delivery_failed", at: ctx.at, reason: "agent_disconnected" });
      retained = true;
    } else if (wanted && item.state === "open" && t.from === t.to) {
      retained = true;
    } else if (item.state === "open" || (item.state === "answered" && item.displayState === "sending")) {
      next =
        row?.state === "sending" && item.answerable
          ? reduceItem(item, { type: "answer", at: ctx.at })
          : reduceItem(item, {
              type: "origin_closed",
              at: ctx.at,
              state: t.to ?? "superseded",
              resolvedByOwner:
                t.decider === "owner" ||
                ["answered", "allowed_once", "allowed_for_task", "denied"].includes(t.to ?? ""),
              ...(t.reason === null ? {} : { reason: t.reason }),
            });
    }
    if (next !== item) records.push(itemUpdate(record, next));
  }
  if (wanted && row && !retained) {
    const classified = classifyItem(ctx, row);
    // Do not mistake the item closed in this very write set for a replay of the new state.
    const closed = new Set(records.map((op) => op.id));
    const view = {
      ...ctx,
      records: (kind: string) => ctx.records(kind).filter((record) => kind !== ITEM_KIND || !closed.has(record.id)),
    };
    const raised = raiseItem(view, classified.item, redactor);
    records.push(...(raised.writes.records ?? []));
    audit.push(...(raised.writes.audit ?? []));
    if (classified.fallback)
      audit.push({
        entity: ITEM_KIND,
        id: raised.item.id,
        decider: "rule:attention.unclassified",
        reason: "unclassifiable_origin",
      });
  }
  for (const record of ctx.records(CANDIDATE_KIND)) {
    const candidate = readCandidate(record);
    if (
      candidate.entity === t.entity &&
      candidate.id === t.id &&
      candidate.state !== t.to &&
      ["pending", "claimed"].includes(candidate.status)
    )
      records.push({
        op: "update",
        kind: CANDIDATE_KIND,
        id: record.id,
        expectedVersion: record.version,
        fields: jsonFields({ candidate: { ...candidate, status: "expired", leaseUntil: 0 } }),
        decider: "rule:attention.expire",
      });
  }
  if (notification.notify && row) {
    const key = notificationKey(t.entity, t.id, row.state, row.since);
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
            state: row.state,
            since: row.since,
            ...(row.reason === undefined ? {} : { reason: row.reason }),
            displayName: redactor.text(typeof row.fields["changeId"] === "string" ? row.fields["changeId"] : t.id),
            status: "pending",
            attempts: 0,
            epoch: 0,
            leaseUntil: 0,
          },
        }),
        decider: "rule:attention.notify",
      });
  }
  for (const predicate of notification.unknown)
    audit.push({ entity: t.entity, id: t.id, decider: "rule:attention.unknown_predicate", refs: { predicate } });
  return { records, audit };
}
export function registerAttentionObserver(
  registry: Registry,
  redactor = new Redactor(),
  states = attentionStates,
): void {
  registry.registerTransitionObserver("attention", (ctx, t) => observeAttention(ctx, t, redactor, states));
}
