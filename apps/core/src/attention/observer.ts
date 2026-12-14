import { notificationKey, type EntityId } from "@talktalk/protocol";

import { Redactor } from "../secrets/redaction.ts";
import type { Registry, Transition } from "../store/registry.ts";
import type { ReadContext, RecordOp, StateRow, Writes } from "../store/types.ts";
import { CANDIDATE_KIND, readCandidate } from "./candidate-records.ts";
import { attentionStates, type AttentionState } from "./catalogue.ts";
import { ciOutcome, observeCi } from "./ci-observation.ts";
import { classifyItem, sameSubject } from "./classify.ts";
import { itemUpdate, raiseItem } from "./dedupe.ts";
import { observeEpisode } from "./episode.ts";
import { reduceItem, type Item } from "./item.ts";
import { shouldNotify } from "./notify-rule.ts";
import { ITEM_KIND, jsonFields, readItem } from "./records.ts";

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

function peersFor(
  ctx: ReadContext,
  item: Item,
  states: readonly AttentionState[],
  registered: (entity: EntityId) => boolean,
) {
  const entities: readonly EntityId[] = item.kind === "approval" ? ["approval", "task"] : [item.subject.entity];
  return entities
    .filter(registered)
    .flatMap((entity) => ctx.list(entity))
    .filter((peer) => {
      const spec = states.find((entry) => entry.entity === peer.entity && entry.state === peer.state);
      return (
        spec &&
        needsItem(spec, peer, shouldNotify(spec, peer).notify) &&
        classifyItem(ctx, peer).item.dedupeKey === item.dedupeKey
      );
    })
    .toSorted((a, b) => a.entity.localeCompare(b.entity) || a.id.localeCompare(b.id));
}

function observeAttention(
  ctx: ReadContext,
  t: Transition,
  redactor: Redactor,
  states: readonly AttentionState[] = attentionStates,
  registered: (entity: EntityId) => boolean = (entity) => entity === t.entity,
): Writes {
  const relevantState = (state: string | null) =>
    states.some(
      (entry) =>
        entry.entity === t.entity &&
        entry.state === state &&
        (entry.notify !== "never" ||
          entry.kind === "needs_owner" ||
          entry.kind === "unknown" ||
          ((t.entity === "approval" || t.entity === "question") && state === "sending")),
    );
  if (!relevantState(t.from) && !relevantState(t.to)) return {};
  // A field-only PR observation matters even though from/to/reason are unchanged.
  if (t.from === t.to && t.fromReason === t.reason && !t.fieldsChanged.includes("pr")) return {};
  const row = ctx.get(t.entity, t.id);
  const spec = states.find((entry) => entry.entity === t.entity && entry.state === t.to);
  const notification = row && spec ? shouldNotify(spec, row) : { notify: false, unknown: [] };
  const ci = row?.entity === "task" ? observeCi(ctx, row) : undefined;
  const currentEpisode = observeEpisode(ctx, t);
  const records: RecordOp[] = [...currentEpisode.writes, ...(ci?.writes ?? [])];
  const audit: NonNullable<Writes["audit"]>[number][] = [];
  const wanted = row && spec && needsItem(spec, row, notification.notify);
  const related = ctx.records(ITEM_KIND).filter((record) => sameSubject(readItem(record), t.entity, t.id));
  let retained = false;
  let notificationItem: Item | undefined;
  for (const record of related) {
    const item = readItem(record);
    let next = item;
    if (row?.state === "delivery_failed" && item.state === "answered" && item.displayState === "sending") {
      next = reduceItem(item, { type: "delivery_failed", at: ctx.at, reason: "agent_disconnected" });
      retained = true;
    } else if (
      wanted &&
      item.state === "open" &&
      t.from === t.to &&
      (t.to !== "awaiting_merge" || t.fromReason === t.reason)
    ) {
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
    if (retained) notificationItem = next;
    if (next !== item) {
      records.push(itemUpdate(record, next));
      // If a shared request is cleared and re-raised in this round, the old subject owns both
      // writes. Other callbacks still see its open item and dedupe, regardless of callback order.
      if (item.kind !== "approval" && item.state === "open" && next.state !== "open") {
        const successor = peersFor(ctx, item, states, registered).find(
          (peer) => !sameSubject(item, peer.entity, peer.id),
        );
        if (successor) {
          const view = {
            ...ctx,
            records: (kind: string) =>
              ctx
                .records(kind)
                .map((entry) =>
                  kind === ITEM_KIND && entry.id === record.id
                    ? Object.assign({}, entry, { fields: jsonFields({ item: next }) })
                    : entry,
                ),
          };
          const raised = raiseItem(view, classifyItem(ctx, successor).item, redactor);
          records.push(...(raised.writes.records ?? []));
          audit.push(...(raised.writes.audit ?? []));
        }
      }
    }
  }
  if (wanted && row && !retained) {
    const classified = classifyItem(ctx, row);
    // All observers in a round see the same final state view. Nominate one subject for a shared
    // request, independent of transition order; the explicit approval wins over its task mirror.
    const leader = peersFor(ctx, classified.item, states, registered)[0];
    if (!leader || (leader.entity === row.entity && leader.id === row.id)) {
      // Do not mistake the item closed in this very write set for a replay of the new state.
      const closed = new Set(records.map((op) => op.id));
      const view = {
        ...ctx,
        records: (kind: string) => ctx.records(kind).filter((record) => kind !== ITEM_KIND || !closed.has(record.id)),
      };
      const raised = raiseItem(view, classified.item, redactor);
      notificationItem = raised.item;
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
  }
  for (const record of ctx.records(CANDIDATE_KIND)) {
    const candidate = readCandidate(record);
    if (
      candidate.entity === t.entity &&
      candidate.id === t.id &&
      (candidate.state !== t.to || (candidate.ciEvent !== undefined && candidate.ciEvent !== ci?.event)) &&
      ["pending", "claimed", "suppressed", "exhausted"].includes(candidate.status)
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
  if (notification.notify && row && (!wanted || notificationItem)) {
    const request = notificationItem?.kind === "approval" && ["pending", "waiting_approval"].includes(row.state);
    const key = request
      ? `item:${notificationItem?.id}:request`
      : notificationItem
        ? `item:${notificationItem.id}:${row.state}:episode:${currentEpisode.seq}${row.state === "awaiting_merge" ? `:ci:${ci?.event}` : ""}`
        : `${notificationKey(t.entity, t.id, row.state, row.since)}:episode:${currentEpisode.seq}`;
    const existing = ctx.record(CANDIDATE_KIND, key);
    if (request && existing && row.entity === "approval") {
      const candidate = readCandidate(existing);
      if (candidate.entity === "task" && ["pending", "claimed", "exhausted"].includes(candidate.status))
        records.push({
          op: "update",
          kind: CANDIDATE_KIND,
          id: key,
          expectedVersion: existing.version,
          fields: jsonFields({
            candidate: {
              ...candidate,
              entity: row.entity,
              id: row.id,
              state: row.state,
              since: row.since,
              episode: currentEpisode.seq,
            },
          }),
          decider: "rule:attention.approval_subject",
        });
    }
    if (!existing)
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
            episode: currentEpisode.seq,
            ...(row.state === "awaiting_merge" ? { outcome: ciOutcome(row), ciEvent: ci?.event } : {}),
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
  registry.registerTransitionObserver("attention", (ctx, t) =>
    observeAttention(ctx, t, redactor, states, (entity) => registry.entity(entity) !== undefined),
  );
}
