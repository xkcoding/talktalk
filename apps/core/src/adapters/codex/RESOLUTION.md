# Request delivery evidence

Task 3.2 composes `CodexRequests` with `CodexResolution`. Request versions, queued/sending fences, sanitized decisions, effect identity and host write evidence are committed through the existing atomic request store. Only accept/decline/answers intent identifiers are persisted here; no wire payload, arbitrary host metadata or secret answer text is stored.

## C13 / C9 handoff

Queueing requires the exact request key, current connection/attempt origin, a `sending` approval or question precondition and the expected request version. It records intent, not authorization or delivery. Before sending, the injected `ResponsePorts.current` must consult authoritative current claim/lease, control version, mandate version, attempt generation, request state/version and the authorized decision. It must also apply C9's scope rules. A caller's saved `EffectContext` is insufficient. Missing/failed current checks refuse the write.

The adapter serializes a version-fenced transition to `sending` with journal consumption before invoking the host. A resolved notification while queued clears the request and invalidates the queued version. Concurrent senders cannot both transition. An outbox effect cannot be reused for a second request, including concurrent queue operations. Neither a committed queue nor `accepted_locally` changes C13 to allowed/denied.

Task 3.3 supplies protocol decision rendering and scope checks; this component does not infer policy, task grants, permission subsets or owner authority. Product expiry is C13-owned; no timer or deadline is fabricated here.

## C7 handoff

`ResponsePorts.write` is an injected boundary, not a new host implementation. The owning integration must combine response rendering/transport with C7's final atomic write fence. That fence repeats the current claim, control/mandate/generation and request state/version checks at byte acceptance. It must use the entry's typed RPC ID, not itemId or approvalId. It must not acknowledge a merely scheduled write.

A positive receipt carries a durable nonsecret record with exact request key, outbox ID, claim epoch, sending request version and a source offset in the same lane/connection journal order as incoming frames. That offset must follow the request and precede matching `serverRequest/resolved` to prove answered. A bare C2 `written: true` receipt is insufficient; the integration must supply the durable C7 record. There is no fallback that invents an offset from local scheduling.

A known final-gate rejection records `not_written`; subsequent resolution is cleared. Exceptions, crashes after the sending fence, malformed/mismatched evidence and unrecorded writes remain uncertain and are never resent. A store failure blocks the live mapping until reconstruction; a lost commit acknowledgement can recover a durable written record from the store.

## Observations and recovery

- `serverRequest/resolved` correlates thread ID plus typed RPC ID in the source epoch. Numeric `0` differs from string `"0"`. Duplicate resolutions publish one durable event.
- Positive recorded write before matching resolution yields `answered` with delivery identity. An open/queued/known-unwritten request yields `cleared`. Sending without conclusive recorded evidence yields `ambiguous` without delivery identity.
- If resolution is processed while a host receipt is still pending, ambiguity stays terminal. A later local receipt can describe local acceptance but cannot retroactively replace the already committed resolution. Integrations should deliver durable host evidence in journal order; operator reconciliation of late evidence belongs to C13/C7, not automatic resend.
- `item/completed` stores the actual item status separately, including failed/declined/interrupted/unknown. It cannot establish the chosen decision. Lifecycle owns emission of `item.completed`; request persistence does not emit a duplicate.
- Restart validates stored origins, state/evidence consistency and unique effect identities. It preserves sending uncertainty. Replaying historical observations never reopens requests.

## Verification

`bun test apps/core/src/adapters/codex/resolution.test.ts --randomize --rerun-each 10` passed 310/310 executions (31 cases; seed 3157421882). The initial regression failed because a no-write resolved notification left the last event as `request.opened` rather than `request.resolved(cleared)`. Cases cover accept/decline acknowledgement, queued-clear races, current/final fencing, concurrent senders, uncertain and delayed writes, duplicate/wrong identities, item outcomes, stale contexts, mismatched/out-of-order host proof, store failure and restart. All tests use injected memory ports; this is no evidence of a real host or Codex contract run.
