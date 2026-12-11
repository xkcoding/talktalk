// Core side of the journal stream (design D3, INV-DISPATCH-007): each record is applied by one
// `lane.record` command whose command id is derived from (laneId, offset), so the store's receipt
// makes the apply happen at most once across reconnects and core restarts. The acknowledgement is
// sent only after the commit returned. What a record means is decided by the consumer's sink
// (C8 maps agent lines, C11 the facts); this module only guarantees order and exactly-once.
import { createHash } from "node:crypto";

import type { CommandId, LaneId } from "@talktalk/protocol";

import type { Store } from "../../store/store.ts";
import type { AuditEntry, HandlerContext, JsonObject, Writes } from "../../store/types.ts";
import type { JournalRecord } from "../journal/record.ts";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** `cmd_<26 Crockford characters of sha256(laneId, offset)>`: the same id on every core boot. */
export function laneRecordCommandId(laneId: LaneId, offset: number): CommandId {
  const digest = createHash("sha256").update(`lane.record:${laneId}:${offset}`).digest();
  let body = "";
  for (let i = 0; i < 26; i += 1) body += CROCKFORD.charAt((digest[i] ?? 0) % 32);
  return `cmd_${body}`;
}

/** Turns one journal record into the consumer's writes, inside the applying transaction. */
export type LaneRecordSink = (ctx: HandlerContext, laneId: LaneId, record: JournalRecord) => Writes;

export const noWrites: LaneRecordSink = () => ({});

export type ApplyOutcome =
  | { readonly kind: "applied"; readonly offset: number }
  | { readonly kind: "duplicate"; readonly offset: number }
  | { readonly kind: "refused"; readonly offset: number; readonly code: string }
  /** Not committed (store read-only or busy): not acknowledged, so the lane host resends it later. */
  | { readonly kind: "unavailable"; readonly offset: number };

const TRANSIENT = new Set(["store_unavailable", "store_busy"]);

/** A `tt` call the lane host refused is audited by the core, naming the lane (INV-DISPATCH-009). */
function refusalAudit(laneId: LaneId, record: JournalRecord): AuditEntry[] {
  if (record.dir !== "meta" || record.event !== "tt.refused") return [];
  const { reason, op, generation, callId } = record.detail;
  return [
    {
      entity: "lane",
      id: laneId,
      to: "tt_refused",
      reason: typeof reason === "string" ? reason : "refused",
      decider: "code:lanes.tt-server",
      refs: {
        op: typeof op === "string" ? op : "",
        generation: typeof generation === "number" ? generation : 0,
        callId: typeof callId === "string" ? callId : "",
        offset: record.offset,
      },
    },
  ];
}

/** Refs only: the record's content enters the receipt digest as a hash, never as text. */
function recordArgs(laneId: LaneId, record: JournalRecord): JsonObject {
  const content = createHash("sha256")
    .update(JSON.stringify({ ...record, at: undefined }))
    .digest("hex");
  return { laneId, offset: record.offset, connEpoch: record.connEpoch, dir: record.dir, content };
}

/**
 * Applies one record. `duplicate` = its (laneId, offset) committed before: nothing is applied again
 * and the caller acknowledges it again. A refused record is receipted too and still acknowledged
 * (re-sending it would be refused the same way); the refusal is in the receipt and audit trail.
 */
export async function applyLaneRecord(
  store: Store,
  laneId: LaneId,
  record: JournalRecord,
  sink: LaneRecordSink,
): Promise<ApplyOutcome> {
  const command = {
    commandId: laneRecordCommandId(laneId, record.offset),
    name: "lane.record",
    args: recordArgs(laneId, record),
    actor: `module:lanes`,
  };
  const outcome = await store.commit(command, (ctx) => {
    const writes = sink(ctx, laneId, record);
    const own = refusalAudit(laneId, record);
    return { result: { offset: record.offset }, ...writes, audit: [...(writes.audit ?? []), ...own] };
  });
  if (outcome.duplicate) return { kind: "duplicate", offset: record.offset };
  if (outcome.ok) return { kind: "applied", offset: record.offset };
  if (TRANSIENT.has(outcome.error.code)) return { kind: "unavailable", offset: record.offset };
  return { kind: "refused", offset: record.offset, code: outcome.error.code };
}
