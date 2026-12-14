import { createHash } from "node:crypto";

import type { RequestEntry } from "../../../adapters/codex/request-state.ts";
import { requestKeyOf } from "../../../adapters/contract.ts";
import type { EventOf, SessionIdentity } from "../../../adapters/contract.ts";
import { jsonFields } from "../../../attention/records.ts";
import { Redactor } from "../../../secrets/redaction.ts";
import type { Registry } from "../../../store/registry.ts";
import { recordTableSql } from "../../../store/schema.ts";
import type { JsonObject, ReadContext, Writes } from "../../../store/types.ts";

export const REQUEST = "relay.request";
const ITEM = "relay.item";
export function registerRequests(registry: Registry) {
  registry.registerMigrations("relay", [
    {
      version: 1,
      sql:
        recordTableSql("agent_requests") +
        recordTableSql("relay_items") +
        `CREATE UNIQUE INDEX request_connection ON agent_requests(json_extract(fields,'$.laneId'),json_extract(fields,'$.connEpoch'),json_type(fields,'$.requestId'),json_extract(fields,'$.requestId'));`,
    },
  ]);
  registry.registerRecordKind({ kind: REQUEST, table: "agent_requests" });
  registry.registerRecordKind({ kind: ITEM, table: "relay_items" });
}

function itemKey(o: SessionIdentity, turn: string | undefined, item: string) {
  return createHash("sha256")
    .update(JSON.stringify([o.laneId, o.connEpoch, o.attemptId, o.generation, turn, item]))
    .digest("hex");
}

export function currentTask(ctx: ReadContext, o: SessionIdentity) {
  const row = ctx.get("task", o.taskId);
  if (!row || !["running", "waiting_approval", "blocked"].includes(row.state)) return undefined;
  const f = row.fields;
  return f["attemptId"] === o.attemptId &&
    f["laneId"] === o.laneId &&
    f["generation"] === o.generation &&
    f["connEpoch"] === o.connEpoch &&
    f["instanceId"] === o.instanceId
    ? row
    : undefined;
}

export function validOrigin(ctx: ReadContext, event: EventOf<"item.started" | "request.opened" | "question.asked">) {
  const o = event.origin;
  if (!currentTask(ctx, o) || event.source.laneId !== o.laneId || event.source.connEpoch !== o.connEpoch) return false;
  if (event.type === "item.started") return true;
  const key = requestKeyOf(event.request);
  return (
    key.ok &&
    key.value === event.requestKey &&
    event.request.laneId === o.laneId &&
    event.request.connEpoch === o.connEpoch
  );
}
type Intake = EventOf<"item.started" | "request.opened">;
export function intake(ctx: ReadContext, event: Intake, entry?: RequestEntry, redactor = new Redactor()): Writes {
  if (event.historical || event.source.kind !== "journal") return {};
  const origin = event.origin,
    offset = event.source.journalOffset;
  if (
    !validOrigin(ctx, event) ||
    (entry &&
      (event.type !== "request.opened" ||
        entry.requestKey !== event.requestKey ||
        entry.itemId !== event.itemId ||
        entry.turnId !== event.turnId ||
        entry.threadId !== event.threadId ||
        entry.method !== event.method ||
        entry.openedAt.kind !== "journal" ||
        entry.openedAt.journalOffset !== offset))
  ) {
    return {
      audit: [
        {
          entity: "relay",
          id: origin.taskId,
          to: "rejected",
          reason: "stale_origin",
          decider: "code:relay.intake",
          refs: { attemptId: origin.attemptId, generation: origin.generation, offset },
        },
      ],
    };
  }
  const id = event.itemId === undefined ? undefined : itemKey(origin, event.turnId, event.itemId);
  if (event.type === "item.started") {
    if (!id || ctx.record(ITEM, id)) return {};
    return {
      records: [
        {
          op: "insert",
          kind: ITEM,
          id,
          fields: jsonFields({
            offset,
            kind: event.kind,
            detail: event.detail === undefined ? undefined : redactor.text(event.detail),
          }),
          decider: "agent",
        },
      ],
    };
  }
  if (ctx.record(REQUEST, event.requestKey)) return {};
  const started = id ? ctx.record(ITEM, id)?.fields : undefined;
  const item = started && typeof started["offset"] === "number" && started["offset"] < offset ? started : undefined;
  // C8 publishes a short event and the structured fields in the same snapshot.
  const context = entry?.requestKey === event.requestKey ? entry.context : undefined;
  const safe = redactor.data({
    action: event.action,
    permissions: entry?.permissions ?? null,
    request: context?.request ?? {},
    item: context?.item ?? item ?? null,
  });
  const fields: JsonObject = jsonFields({
    ...origin,
    requestKey: event.requestKey,
    requestId: event.request.rpcId,
    threadId: event.threadId,
    turnId: event.turnId,
    itemId: event.itemId,
    method: event.method,
    kind: event.kind,
    availableDecisions:
      entry?.decisionsValid === false
        ? []
        : (entry?.availableDecisions?.filter(
            (d) => !event.availableDecisions || event.availableDecisions.includes(d),
          ) ?? event.availableDecisions),
    offset,
    state: "open",
    ...(safe.ok && safe.value && typeof safe.value === "object" && !Array.isArray(safe.value) ? safe.value : {}),
    problems: context?.problems,
    redacted: context?.redacted || !safe.ok,
  });
  return { records: [{ op: "insert", kind: REQUEST, id: event.requestKey, fields, decider: "agent" }] };
}
