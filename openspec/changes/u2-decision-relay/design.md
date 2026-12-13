# Design: u2-decision-relay

## Context

See `proposal.md` for motivation. Binding inputs:
- Codex approval protocol: Codex app-server documentation, sections "Approvals", "`tool/requestUserInput`", "Permission requests" (CX, read 2026-12-10; overview §0). Documented order: `item/started` → `item/commandExecution/requestApproval` (or `item/fileChange/requestApproval`; server request, JSON-RPC id = requestId) → our response `{decision}` → `serverRequest/resolved {threadId, requestId}` ("answered or cleared") → `item/completed`. Pending requests are cleared on turn start, turn completion or interruption. One network answer may unblock several queued requests to the same destination.
- `docs/architecture/overview.md` §2.5.1 (persisted mapping, ack vs. cleared, decision mapping), §2.7 (lifecycle), §2.11 (attention dedupe and route-back), §7.2 (flow and variants), §8.1–8.2 (crash points, recovery).
- `design/system/status.json` `approval` (states, transitions, reasons; `sending.after.ms = 15000` drives the shell's "等待对方确认" label from `since`), `design/system/states.md` §6.3 (expired / superseded / delivery_failed are core-owned), `design/screens/approval-card/spec.md` (card content, tiers, options).

`app/approval/` is an application module: command handlers that call pure deciders (state machine transitions) and emit changes and effects through `core-store`'s `commit()`.

## Goals / Non-Goals

**Goals:** a single place that owns the approval and question lifecycle; replay- and restart-safe; honest acknowledgement; no stuck states.

**Non-Goals:** UI, attention storage, wire encoding, classification (see proposal Non-goals).

## Decisions

### D1. Persisted request table keyed by connection epoch

`agent_requests(laneId, connEpoch, requestId, threadId, turnId, itemId, method, kind, normalizedActionRef, state: open|answered|resolved, answeredOutboxId?, answeredAt?, resolvedAt?, itemStatus?)`, primary key `(laneId, connEpoch, requestId)` (overview §2.5.1, RC5). Item details are joined from the record of the earlier `item.started` with the same `itemId` (kept by this module from the normalized event stream). JSON-RPC ids are unique per connection only, hence the epoch. Alternative: key by `itemId` — wrong: several requests can refer to one item over time, and the response must carry the requestId.

### D2. Acknowledgement decided by journal order, not by arrival of `resolved` alone

`lane-host` journals our outbound writes (`out` records with `(outboxId, claimEpoch)`) in the same offset sequence as agent messages. When `request.resolved` arrives at offset `o`, the request counts as **acknowledged** iff an `out` record for its answer exists at an offset `< o`; otherwise it was **cleared**. `item.completed` for the item at an offset after our write is accepted as an ack as well (covers a missed `resolved`). This removes the ambiguity in CX's "answered or cleared" without timing heuristics. Alternative: treat any `resolved` after our answer was *queued* as an ack — wrong when the clear races the write (the send gate may have superseded our write).

### D3. Effects and fencing

Answers are `once` effects on the attempt's serial key with the protocol's send-gate preconditions (C0 design D18) `{controlVersion, attemptGeneration, mandateVersion, approvalState: sending, requestKey}`, where the `requestKey` precondition holds while that agent request is open on its connection epoch; question answers carry `questionState: sending` instead of `approvalState` (overview §2.2 send gate, INV-OUTBOX-004). `controlVersion` (not the task row version) is used so that `running ⇄ waiting_approval` while another approval resolves never supersedes a queued answer. A cleared request closes its `requestKey`, so a queued answer is superseded and never written. A cancel supersedes queued answers on the same serial key (INV-DISPATCH-003). When the send gate supersedes an answer **only** because `mandateVersion` moved (for example, an owner grant), the module re-decides the still-open request (D6). This depends on `core-store` reporting which precondition failed.

### D4. Status registry changes this change uses (registered by `protocol`)

| Gap | Proposal | Why |
|---|---|---|
| G-10 (already proposed, overview §12.3) | `approval.superseded` reason `cleared` | Codex cleared the request before our answer |
| **G-13** (C0, owner confirms at sign-off) | Transition `approval.sending → superseded` with reasons `cleared`, `task_ended` | The owner answered, but the agent cleared the request or the attempt ended before the answer went in flight; the send gate superseded the write. Without it the approval would have to claim `delivery_failed` (wrong: nothing failed, nothing should be resent) or stay `sending` forever |
| **G-18** (C0, proposed, approved by the owner 2026-12-10) | Entity `question`: `pending` → sending, superseded; `sending` → answered, delivery_failed, superseded; `answered` terminal; `superseded` reasons `task_ended`, `cleared`; `delivery_failed` reason `agent_disconnected` → sending; row `question` on topic `questions`; owner command `question.resend` | The question card (D1 `needs-you`) needs the same honest lifecycle as approvals: sending, acknowledged, cleared, failed delivery |

**Owner sign-off, 2026-12-13.** In chat with the lead, the owner approved the following
transitions from `delivery_failed` in `7407239c` (`packages/protocol/src/states.ts` and
`design/system/status.json`). Further registry changes require separate owner approval.

| Entity | Approved destinations from `delivery_failed` |
|---|---|
| `approval` | `sending`, `allowed_once`, `allowed_for_task`, `denied`, `superseded` |
| `question` | `sending`, `answered`, `superseded` |

Only the ordered lane journal can prove that the agent received our write. D2 requires a
matching `out` before the acknowledgement. The recorded decision comes from that write,
even when the owner has since queued a different reply. A resolution without a preceding
write proves a clear and leads to `superseded(cleared)`. Only the owner may request a
resend to `sending` while the request remains open on a live connection. Journal catch-up
never sends another answer.

A write awaiting acknowledgement on a live connection stays in `sending`. The shell
shows "等待对方确认" after 15 seconds. If the attempt ends or the connection is lost
before acknowledgement, the state becomes `delivery_failed(agent_disconnected)`.
This requires no new `no_ack` reason.

### D5. Expiry: per-instance TTL, decline on expiry

TTL is an agent-instance setting (Q13: core-owned timer per agent; Codex documents `autoResolutionMs` only for `requestUserInput`, and approval timeouts are unknown — `codex-adapter` measures them). No TTL configured = no expiry; the request waits, the owner was notified once. On expiry the core sends `decline` (fail closed, overview §2.7 "unavailable means not allowed") so the lane is not blocked forever. Timer key `(approvalId)` through the injected Scheduler; the deadline is a column, re-armed by `recovery.run` (T10, T11). Alternative: expire without answering — the agent stays blocked until the turn ends; rejected for P1. Alternative: answer `accept` on expiry — violates P3.

Note for the owner: the registry copy for `approval.expired.timeout` is "对方已停止等待" (the agent stopped waiting); with D5 the core stops waiting and declines. Proposed copy change in open questions.

### D6. Re-decision after a mandate change

A queued automatic answer recorded against mandate version `v` is superseded when the mandate becomes `v+1`. Leaving the request unanswered would stall the agent; sending the old decision would bypass the send gate. Re-deciding is safe because nothing was sent (P5 is about unknown outcomes, not superseded ones). Only automatic answers are re-decided automatically; an owner answer superseded by a mandate change is re-applied only if the owner's decision is still offered under the new mandate (it always is: owner grants only widen), otherwise the approval returns to the owner.

### D7. Deduplication of owner items

Approval items: dedupe key `approval:<requestKey>` (protocol C0, overview §2.11, INV-APPROVAL-001): one item per agent request. CX's per-destination network unblocking needs no merging here: requests Codex unblocks itself arrive as `serverRequest/resolved` without our answer and become `superseded(cleared)`. Merging identical parallel requests into one card (`approval:<attemptId>:<normalizedActionDigest>`) was considered and left as an owner question: it would change C0's key format and make one decision fan out to several JSON-RPC answers. Requests for the same `itemId` replace the older request (`superseded(newer)`) and re-point the item, so the owner still sees one card and no second notification (dedupe of notification candidates by item id, `attention`). Question items: `question:<attemptId>:<hash(normalized text + options)>` (overview §2.11).

### D8. Questions

`tt ask` arrives as `tt.ask` (T7) via `lane-host`; Codex `item/tool/requestUserInput` arrives as a request of kind question (`codex-adapter`). Both become question items; the task goes `blocked(owner_input)` (status.json `task.blocked.owner_input`). Delivery: `tt` answers go to the waiting call through `lane-host` (`delivered` or `no waiter`); with no waiter the answer is stored on the question and returned to the next identical `tt ask` from the same attempt (idempotent pickup, so this delivery is `idempotent` class). Codex answers are `once` effects acknowledged like approvals (D2). Question states follow C0's G-18 entity: the owner's answer moves `pending → sending`; a `tt` answer delivered to a waiter or stored for pickup, or a Codex answer acknowledged by journal order, moves `sending → answered`; a request cleared before our write, or the attempt ending, moves `pending | sending → superseded` (`cleared` | `task_ended`); a lost lane while a Codex answer is unacknowledged moves `sending → delivery_failed(agent_disconnected)`, and only the owner's `question.resend` moves it back to `sending` (as INV-APPROVAL-003 for approvals). A `tt ask` call that times out does not supersede the question: it stays `pending` and the answer is kept for pickup. Alternative kept by G-7 earlier (no question entity, attention item state only) — rejected: it cannot show "sending" or a failed delivery, and the D1 question card needs both.

### D9. Secrets in answers

Owner answers pass `credentials` redaction (INV-CRED-003). A hit blocks the send: talktalk has no safe way to pass a secret mid-turn except forward injection at lane start (overview §2.12, R-A11), which needs a credential ref in the mandate (tier 3) and a new attempt.

### D10. Review of concurrent requests and delivery evidence

- **Control version (D3).** The dispatch contract (C11 D2, C0 D18) increments
  `controlVersion` only on cancellation, retry, verification, finalization, unknown
  outcome, success or failure. Waiting for another owner answer does not increment
  it. Dispatch must include `endAttempt` for the outgoing attempt in the transaction
  that invalidates its sends, before any interrupt. The send gate alone only
  supersedes an effect. An isolated version bump while an owner reply is queued
  would strand the card in `sending`. The dispatch implementation is absent in
  this checkout, so this transaction boundary remains an integration requirement.
  Rebinding that reply to a new control version would defeat cancellation.
- **Same item (D7).** The scenario “Agent re-requests the same item” requires
  answering only the newer RPC. The prior pending request's local `resolved` with
  reason `newer` retires its route. It carries no write evidence and implies no
  acknowledgement from Codex. Sending even a decline to the old RPC could affect
  the replacement action. If an adapter needs two independent answers, it must
  preserve distinct item identities or report a protocol incompatibility.
- **Network release.** A single Codex `accept` may release other outstanding
  requests to that destination. The card warns before Allow once, including
  when the port is unknown. The relay sends one RPC response and waits for the
  agent to clear peers individually. An unknown port cannot support a task grant.
- **Pending peers (D6).** “Two requests for the same network destination” permits
  a peer to remain pending. A task grant applies automatically to later matching
  requests. It also invalidates queued intents, which are re-decided under D6.
  A card already waiting for the owner has no queued intent. Keeping it pending
  preserves the owner's ability to deny that particular request until Codex
  explicitly clears it.

A fresh question after the owner has chosen an answer requires a new choice.
Only concurrent pending questions share a choice. A timed-out `tt ask` carries
one pickup opportunity, reserved by the next matching call in the same transaction.
A failed card retains its original resend identity even when a fresh prompt takes
its place in the queue.

A failed automatic reply raises an owner decision without a new automatic timer.
Its original effect may already have reached the lane. Later ordered evidence
can settle a failed delivery directly (D2), including a deadline's unknown effect.
Only an owner command can resend. Each decision effect stores the rule or grant
reference, owner or timer at enqueue time. The renderer accepts timer declines
only and applies the same incomplete-context restrictions to rules and grants.

## Interfaces consumed

| From capability | What |
|---|---|
| `codex-adapter` (C8) | Normalized `item.started`, `request.opened{requestKey, itemId?, kind, action, availableDecisions?}`, `request.resolved{requestKey}`, `question.asked`, `item.completed`, `turn.completed`; `respond(requestKey, decision)` encoding; measured approval timeout behaviour (for the TTL default) |
| `authorization` (C9) | `normalize`, `decide` (outcome, reasons, tier, options, grant preview, decider), `appendGrant` (owner, tier ≤ 2) |
| `attention` (C10) | Create/re-point/supersede/answer items by dedupe key with origin and options; notification candidates deduped per item |
| `dispatch` (C11) | Current attempt lookup and generation fence; transitions `running ⇄ waiting_approval`, `running ⇄ blocked(owner_input)`; attempt-terminal events; serial key per attempt |
| `core-store` (C1, transitive) | `commit()`, receipts, outbox with send gate and supersede reason, Scheduler timers, `unknown` resolution by probe |
| `lane-host` (C7, dependency) | Journal order of `out` records versus agent messages; `tt.ask` forwarding and delivered / no-waiter results |
| `credentials` (C3, transitive) | Redaction of owner answers and notes |
| `protocol` (C0) | Approval states including G-10 and G-13; question entity G-18 (approved by the owner 2026-12-10) and command `question.resend`; send-gate preconditions `{controlVersion, attemptGeneration, mandateVersion, approvalState?, questionState?, requestKey?}` (D18); invariant ids INV-APPROVAL-001..006 |

## Interfaces provided

| To capability | What |
|---|---|
| `shell-lanes-approvals` (C14) via `attention` and snapshots | Approval rows `{state, since, reason?, asOf}`, card content (agent, lane, change, action, reasons, tier, options, grant preview) |
| `slice1-acceptance` (C16) | Commands `attention.answer`, `approval.resend`, `question.resend`; the U2 replay fixtures and metric report |

## Risks / Trade-offs

- [Codex drops `serverRequest/resolved` in a future version] → `item.completed` after our write also acks (D2); replay fixtures pin the documented order; the opt-in real-Codex run checks both answered and cleared requests.
- [Identical parallel requests show as separate cards] → rare in S4's runs (8 sequential approvals); an "allow for task" grant answers later matching requests; merging is an owner question.
- [Decline on expiry ends work the owner might have allowed] → TTL is opt-in per instance; expired is visible with its decider.

## Migration Plan

New tables (`agent_requests`, approvals, questions with G-18 states) via `core-store` migrations; no existing data.

## Open Questions

- Default approval TTL per agent instance (none vs. a value), pending `codex-adapter`'s measurement; does not change the spec (TTL is a setting).
- Registry copy for `approval.expired.timeout` under D5 (for example "等待超时，已自动拒绝" instead of "对方已停止等待"); a `protocol`/`status.json` copy change, owner decision.
