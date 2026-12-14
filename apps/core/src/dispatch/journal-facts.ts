import { createHash } from "node:crypto";

import { isIdOf, type LaneId } from "@talktalk/protocol";

import type { JournalRecord } from "../lanes/journal/record.ts";
import { isRecord } from "../store/record.ts";
import type { ReadContext, OutboxRow, FieldPatch } from "../store/types.ts";

function frame(line: string) {
  try {
    const raw: unknown = JSON.parse(line);
    if (!isRecord(raw) || !(typeof raw["id"] === "string" || Number.isSafeInteger(raw["id"]))) return undefined;
    return {
      id: createHash("sha256").update(JSON.stringify(raw["id"])).digest("hex"),
      method: raw["method"],
      response: Object.hasOwn(raw, "result") && !Object.hasOwn(raw, "error"),
    };
  } catch {
    return undefined;
  }
}
// Store correlation metadata only. A session bootstrap reply cannot prove that turn/start ran.
export function journalFacts(ctx: ReadContext, lane: LaneId, record: JournalRecord): FieldPatch {
  if (record.dir === "meta") return {};
  const rpc = frame(record.line);
  if (!rpc) return {};
  const key = "rpc_" + record.connEpoch + "_" + rpc.id;
  if (record.dir === "out") {
    if (rpc.method !== "turn/start") return {};
    return { [key]: { id: record.outboxId, epoch: record.claimEpoch, offset: record.offset } };
  }
  if (!rpc.response || rpc.method !== undefined) return {};
  const pending = ctx.record("dispatch.offset", lane)?.fields[key];
  if (
    !isRecord(pending) ||
    !isIdOf("effect", pending["id"]) ||
    typeof pending["epoch"] !== "number" ||
    typeof pending["offset"] !== "number" ||
    pending["offset"] >= record.offset
  )
    return {};
  return { [key]: undefined, ["sent_" + pending["id"] + "_" + pending["epoch"]]: record.offset };
}
export function confirmed(ctx: ReadContext, row: OutboxRow) {
  const p = row.payload;
  if (!isRecord(p) || !isIdOf("lane", p["laneId"])) return undefined;
  // C1 fences the expired claim by incrementing the epoch as it records unknown.
  const cursor = ctx.record("dispatch.offset", p["laneId"]);
  const offset = cursor?.fields["sent_" + row.id + "_" + (row.claimEpoch - 1)];
  return typeof offset === "number" ? p["laneId"] + ":" + offset : undefined;
}
