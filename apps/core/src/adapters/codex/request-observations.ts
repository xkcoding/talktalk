import { isPlainObject } from "@talktalk/protocol";

import { refuse, requestKeyOf, type OpResult, type SessionIdentity, type SourceRef } from "../contract.ts";
import { completedItem, wireId, type EventBody } from "./content-events.ts";
import type { Envelope } from "./envelope.ts";
import { validJournalSource } from "./journal-rpc.ts";
import type { RequestEntry } from "./request-state.ts";

export const terminalRequest = (entry: RequestEntry): boolean =>
  entry.state === "answered" || entry.state === "cleared" || entry.state === "ambiguous";

export function resolutionEvent(entry: RequestEntry): EventBody[] {
  if (entry.state !== "answered" && entry.state !== "cleared" && entry.state !== "ambiguous") return [];
  return [
    {
      type: "request.resolved",
      requestKey: entry.requestKey,
      resolution: entry.state,
      ...(entry.state === "answered" && entry.writeEvidence
        ? { delivery: { outboxId: entry.writeEvidence.outboxId, claimEpoch: entry.writeEvidence.claimEpoch } }
        : {}),
    },
  ];
}

/** Resolution is delivery evidence only. Item outcome is a distinct persisted observation. */
export function requestObservation(
  requests: RequestEntry[],
  envelope: Envelope,
  source: SourceRef,
  identity: SessionIdentity,
  writing: ReadonlySet<string> = new Set(),
): OpResult<readonly EventBody[]> {
  if (envelope.kind !== "notification") return { ok: true, value: [] };
  const params = envelope.params;
  if (!isPlainObject(params)) return { ok: true, value: [] };
  if (
    envelope.method === "turn/completed" &&
    isPlainObject(params["turn"]) &&
    params["turn"]["status"] === "interrupted"
  ) {
    for (const [index, entry] of requests.entries()) {
      if (
        entry.threadId === params["threadId"] &&
        entry.turnId === params["turn"]["id"] &&
        entry.itemStatus === undefined
      )
        requests[index] = {
          ...entry,
          itemStatus: "interrupted",
          itemInterruptedByTurn: true,
          requestVersion: entry.requestVersion + 1,
        };
    }
    return { ok: true, value: [] };
  }
  if (envelope.method === "item/completed") {
    const item = params["item"];
    if (!isPlainObject(item) || !wireId(params["turnId"])) return { ok: true, value: [] };
    const outcome = completedItem(item, params["turnId"], () => "[omitted]")?.find(
      (event) => event.type === "item.completed",
    );
    if (outcome === undefined) return { ok: true, value: [] };
    for (const [index, entry] of requests.entries()) {
      if (entry.threadId === params["threadId"] && entry.turnId === params["turnId"] && entry.itemId === item["id"]) {
        if (entry.itemStatus !== undefined && entry.itemStatus !== outcome.status && !entry.itemInterruptedByTurn)
          return refuse("protocol_error", "item_outcome_conflict");
        if (entry.itemStatus === undefined || entry.itemInterruptedByTurn) {
          const { itemInterruptedByTurn: _provisional, ...definitive } = entry;
          requests[index] = { ...definitive, itemStatus: outcome.status, requestVersion: entry.requestVersion + 1 };
        }
      }
    }
    return { ok: true, value: [] }; // Lifecycle emits item.completed; never emit a second copy here.
  }
  if (envelope.method !== "serverRequest/resolved") return { ok: true, value: [] };
  const id = params["requestId"];
  if (!wireId(params["threadId"]) || (typeof id !== "number" && typeof id !== "string"))
    return refuse("protocol_error", "resolution_identity_invalid");
  const keyed = requestKeyOf({ laneId: identity.laneId, connEpoch: identity.connEpoch, rpcId: id });
  if (!keyed.ok) return keyed;
  const index = requests.findIndex((entry) => entry.requestKey === keyed.value),
    entry = requests[index];
  if (entry === undefined) return { ok: true, value: [] };
  if (entry.threadId !== params["threadId"]) return refuse("protocol_error", "resolution_thread_mismatch");
  if (terminalRequest(entry) || entry.resolvedAt !== undefined) return { ok: true, value: [] };
  if (entry.state === "sending" && writing.has(entry.requestKey)) {
    requests[index] = { ...entry, resolvedAt: source, requestVersion: entry.requestVersion + 1 };
    return { ok: true, value: [] }; // Order the durable receipt before publishing the final classification.
  }
  const proof = entry.writeEvidence;
  const answered =
    proof !== undefined &&
    validJournalSource(proof.source, identity) &&
    validJournalSource(source, identity) &&
    proof.source.journalOffset < source.journalOffset;
  const resolution = answered
    ? "answered"
    : entry.state === "sending" || entry.state === "written"
      ? "ambiguous"
      : "cleared";
  requests[index] = { ...entry, state: resolution, resolvedAt: source, requestVersion: entry.requestVersion + 1 };
  return {
    ok: true,
    value: [
      {
        type: "request.resolved",
        requestKey: entry.requestKey,
        resolution,
        ...(answered && proof !== undefined
          ? { delivery: { outboxId: proof.outboxId, claimEpoch: proof.claimEpoch } }
          : {}),
      },
    ],
  };
}
