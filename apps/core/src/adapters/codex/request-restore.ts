import { checkOrigin, requestStateOk, type SessionIdentity } from "../contract.ts";
import { validJournalSource } from "./journal-rpc.ts";
import { terminalRequest } from "./request-observations.ts";
import type { RequestEntry } from "./request-state.ts";

/** Restart must preserve uncertainty, never turn a persisted sending fence back into an open request. */
export function validRequestState(entry: RequestEntry, identity: SessionIdentity): boolean {
  if (
    !["open", "queued", "sending", "written", "not_written", "answered", "cleared", "ambiguous"].includes(entry.state)
  )
    return false;
  if (entry.method === "item/tool/requestUserInput" && entry.questions === undefined) return false;
  if (entry.method === "item/permissions/requestApproval" && entry.permissions === undefined) return false;
  if (
    entry.authorizedDecision !== undefined &&
    (entry.method === "item/tool/requestUserInput") !== (entry.authorizedDecision === "answers")
  )
    return false;
  const effect = entry.effect,
    proof = entry.writeEvidence;
  if (
    effect !== undefined &&
    (checkOrigin(identity, effect) !== undefined ||
      effect.preconditions.requestKey !== entry.requestKey ||
      !requestStateOk(entry.method === "item/tool/requestUserInput" ? "question" : "approval", effect) ||
      !Number.isSafeInteger(effect.claimEpoch) ||
      effect.claimEpoch < 0 ||
      (entry.authorizedDecision !== "accept" &&
        entry.authorizedDecision !== "decline" &&
        entry.authorizedDecision !== "answers"))
  )
    return false;
  if (entry.state === "open" && (effect !== undefined || entry.authorizedDecision !== undefined)) return false;
  if (
    ["queued", "sending", "written", "not_written", "answered", "ambiguous"].includes(entry.state) &&
    effect === undefined
  )
    return false;
  if (
    proof !== undefined &&
    (effect === undefined ||
      proof.requestKey !== entry.requestKey ||
      proof.outboxId !== effect.outboxId ||
      proof.claimEpoch !== effect.claimEpoch ||
      !Number.isSafeInteger(proof.requestVersion) ||
      proof.requestVersion < 1 ||
      proof.requestVersion >= entry.requestVersion ||
      !validJournalSource(proof.source, identity) ||
      !validJournalSource(entry.openedAt, identity) ||
      proof.source.journalOffset <= entry.openedAt.journalOffset)
  )
    return false;
  if ((entry.state === "written" || entry.state === "answered") && proof === undefined) return false;
  if (proof !== undefined && !["written", "answered", "ambiguous"].includes(entry.state)) return false;
  if (terminalRequest(entry)) {
    const resolved = entry.resolvedAt;
    if (entry.endReason === "abandoned_session_ended")
      return (
        (entry.state === "cleared" || entry.state === "ambiguous") &&
        resolved?.kind === "exit" &&
        resolved.laneId === identity.laneId &&
        resolved.connEpoch === identity.connEpoch
      );
    if (
      resolved === undefined ||
      !validJournalSource(resolved, identity) ||
      !validJournalSource(entry.openedAt, identity) ||
      resolved.journalOffset <= entry.openedAt.journalOffset
    )
      return false;
    if (
      entry.state === "answered" &&
      (proof?.source.kind !== "journal" || proof.source.journalOffset >= resolved.journalOffset)
    )
      return false;
  } else if (
    entry.resolvedAt !== undefined &&
    (entry.state !== "sending" || !validJournalSource(entry.resolvedAt, identity))
  )
    return false;
  return true;
}
