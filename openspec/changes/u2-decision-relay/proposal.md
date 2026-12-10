# Proposal: u2-decision-relay (C13, capability `decision-relay`)

**Stage:** 05 (acceptance criteria). This change locks the acceptance bar for U2; no product code before step 05 sign-off (AGENTS.md R1, `docs/process/stages.md` H1).

**Serves:** `docs/product/vision.md` §5 U2 ("Each question reaches the user once, in context; the answer flows back to the right lane"), U1 (lanes are not blocked by unrelayed decisions), P1 (speak only when a human action is needed), P3 (decisions judged against an explicit scope), P5 (an unknown outcome never authorizes a resend), P9 (the system decides what it can); `docs/security.md` S5. Architecture: `docs/architecture/overview.md` §2.5.1 (Codex approval mapping), §2.7 (approval lifecycle), §2.11 (attention), §3 T6/T7/T8/T10/T11, §5 DP-06/DP-07/DP-17, §6, §7.2 (U2 flow and variants), §8.1–8.2, INV-APPROVAL-001..004; review finding RC5; owner decisions OD6 (no decision model), Q7 (owner answers questions in v1), Q13 (core-owned expiry timer per agent).

## Why

Mid-task decisions are relayed by hand today: a lane stops, the coordinator notices it on a later status check, retypes the question to the owner, and types the answer back into the pane. Nothing guarantees the answer reaches the lane that asked, that it is delivered only once, or that a question is not asked again. Codex's approval protocol has traps that make naïve relaying wrong: the approval request follows `item/started`, its JSON-RPC id is not the item id and is unique only per connection, and `serverRequest/resolved` means either "your answer arrived" or "the request was cleared". Slice 1 needs a state machine that turns each agent request into at most one owner item, routes the answer back to exactly that request, and is honest about delivery.

## Current workflow and baseline

From `docs/product/current-state.md` §3 and `scripts/baseline/out/baseline.json` (60 days, 98 Codex lanes):

| Field | Value |
|---|---|
| `relays.decisionRelays` | 42 decisions relayed into lanes by hand (`relays.answeredLaneQuestions` 27 + `relays.coordinatorNotes` 15); `relays.decisionRelaysPerLane` 0.429 |
| `relays.lanesWithAQuestion` | 16 lanes asked at least one question |
| `authorizations.grants` / `oneShotGrants` | 11 / 11, all single-use; 7 from lane questions, 4 relayed by the coordinator |
| `repeatedQuestions` | 25 repeat asks across lanes, 7 within the same lane |
| `eventsToNotice` | median 2, p90 6, max 9 coordinator events between a lane's question and its answer (26 measured) |
| Answers that reached the wrong lane or never arrived; questions without lane context | not measurable today (TM) |

## What Changes

- **Request intake**: agent requests (`request.opened`, questions from `tt ask` and Codex `item/tool/requestUserInput`) persisted with their durable key `requestKey = (laneId, connEpoch, requestId)` and their item details; replay-safe.
- **Decision**: each request passes `authorization`; allow and deny are answered automatically with an audit row and a trace line; owner decisions become one approval and one attention item.
- **Approval state machine** per `design/system/status.json` `approval`: `pending → sending → allowed_once | allowed_for_task | denied | delivery_failed`; `pending → expired | superseded(newer | task_ended | cleared)`; `sending → superseded(cleared | task_ended)` (G-13); `delivery_failed → sending` only by the owner.
- **Codex mapping**: allow once → `accept`; allow for task → owner grant + `accept`; deny → `decline`; never `acceptForSession` or exec-policy amendments; only decisions in `availableDecisions`.
- **Acknowledgement** from the journal order: `serverRequest/resolved` after our write is the ack; before our write (or with no write) it means the agent cleared the request.
- **Expiry timers** owned by the core, persisted, re-armed after restart.
- **Questions** routed back to the same lane and generation, with the `question` entity's states (G-18, proposed in `protocol`, approved by the owner 2026-12-10) and owner-only `question.resend`; `tt ask` answers kept for pickup when the caller has gone.
- **Send-gate preconditions** per `protocol` (design D18): `{controlVersion, attemptGeneration, mandateVersion, approvalState?, questionState?, requestKey?}`, never the raw task row version.
- **Supersede rules** on attempt end, cancel, newer request, and re-decision after a mandate change.

## Capabilities

### New Capabilities

- `decision-relay`: the lifecycle of agent approval requests and questions from arrival to an acknowledged answer, including deduplication, routing back, acknowledgement, expiry, supersession and delivery failure.

### Modified Capabilities

None.

## Scope

In scope: owned path `apps/core/src/app/approval/**` (overview §11.2).

Non-goals:
- A decision model or a Bot that answers questions (OD6, Q7).
- Rendering the approval card (`shell-lanes-approvals`, C14, approved design `design/screens/approval-card/`), the attention queue and notification posting (`attention`, C10), Codex wire parsing (`codex-adapter`, C8), task state transitions (`dispatch`, C11), classification and grants logic (`authorization`, C9).
- Mid-turn steering of agents (vision §6 non-goal); a deny note is delivered only if the agent protocol carries one.
- Re-asking an expired request from the card (approval-card open question 3; not in v1).

## Guardrails and human review points

- Authorization scope: the task's mandate plus owner grants (`authorization`). Everything code cannot decide goes to the owner (DP-06); questions always go to the owner (DP-07).
- S5 classes are always owner decisions; tier 3 never offers "Allow for task".
- An undeliverable answer is never resent automatically (P5, INV-APPROVAL-003).
- Human checkpoints: every owner-tier approval and every question; delivery failures and unknown outcomes are owner items; the owner confirms the default approval TTL per agent instance (open question).

## Success criteria

- Every agent request yields at most one owner item, including after journal replay and core restart.
- Every owner answer reaches the request it was given for, or the approval ends visibly in `superseded` or `delivery_failed`; nothing is sent to a cleared request or an ended attempt.
- An action granted "Allow for task" is not asked again in that task.
- Measurable targets are in the spec's "Acceptance metrics" requirement.

## Security considerations

The relay is how owner authority reaches agents, so it must not be reachable from lanes: answers enter only through the owner channel (`core-transport`, INV-SEC-001). Owner answers pass `credentials` redaction; an answer that contains a secret is not relayed. Audit rows name the decider of every allow, deny, escalation, expiry and supersession (INV-APPROVAL-004).

## Risks

- Codex changes the meaning or order of `serverRequest/resolved` (R-A2) → replay fixtures assert the documented order; the opt-in real-Codex contract run checks answered and cleared requests (`codex-adapter`, C16).
- Registry entries this change needs (G-10 reason `cleared`, G-13 `approval.sending → superseded`, G-18 entity `question`) are registered by `protocol`; G-13 and G-18 need the owner's approval at sign-off (design.md D4); this change cannot apply until `protocol` carries them.
- Expiry semantics for Codex approvals are undocumented (Q13) → TTL is an instance setting; behaviour on expiry is specified (decline, fail closed).

## Dependencies

- `codex-adapter` (C8): normalized `request.opened`, `request.resolved`, `item.started`, `item.completed`, `question.asked`; answer encoding; `availableDecisions`.
- `authorization` (C9): `normalize`, `decide`, `appendGrant`.
- `attention` (C10): attention items with dedupe key, origin, code-enumerated options, supersede; notification candidates.
- `dispatch` (C11): attempt identity and fencing, task transitions (`waiting_approval`, `blocked(owner_input)`, back to `running`), attempt-terminal events, serial key per attempt.
- `lane-host` (C7, batch 1.2; consumed directly, so listed although overview §11.2 has it only transitively): journal with ordered `out` records, `tt ask` delivery.
- Transitively: `core-store` (outbox, send gate, receipts, timers via the Scheduler).
