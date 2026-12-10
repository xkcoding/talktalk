# Spec Delta: decision-relay

## Purpose

Carries each mid-task decision from a coding agent to the owner at most once, in context, and carries the owner's answer back to exactly the request that asked, with honest acknowledgement, expiry and delivery-failure handling.

## ADDED Requirements

### Requirement: Agent requests are recorded once by their durable key
Each agent approval request SHALL be recorded under `requestKey = (laneId, connEpoch, requestId)` with thread, turn and item ids and the item details from the earlier `item.started` for the same item id. A request seen again (journal replay, restart) SHALL change nothing. (INV-APPROVAL-001)

#### Scenario: Request linked to its started item
- **WHEN** Codex sends `item/started` for item `item_9` (a command execution of `git push origin change/X`) and then an approval request with JSON-RPC id 41 naming `item_9`
- **THEN** one request record exists with key (L, connEpoch, 41), item id `item_9` and the command from the started item

#### Scenario: Same JSON-RPC id on a new connection
- **WHEN** a request with JSON-RPC id 41 arrives on connection epoch 2 after a request with id 41 on epoch 1
- **THEN** two distinct request records exist

#### Scenario: Journal replay
- **WHEN** the same journal record carrying request 41 is applied twice
- **THEN** there is one request record, at most one approval and at most one attention item

#### Scenario: Request without a recorded item
- **WHEN** a request names an item id for which no `item.started` was recorded
- **THEN** the request is recorded with the request's own fields only, and the owner item shows only those fields

### Requirement: Stale or foreign requests are not applied
A request whose attempt id, generation or lane does not match the current attempt of that lane SHALL be rejected and audited, and SHALL produce no approval and no owner item. (INV-DISPATCH-002)

#### Scenario: Request from a previous generation
- **WHEN** a request arrives tagged with generation 1 while the task's current attempt is generation 2
- **THEN** no approval or owner item is created and an audit row records the rejection

### Requirement: Every request is decided by the authorization pipeline
Each recorded request SHALL be normalized and decided by `authorization` against the attempt's current mandate. Allow and deny SHALL be answered automatically with an audit row naming the rule or grant and a trace line, and SHALL create no approval card and no owner item.

#### Scenario: In-scope command answered automatically
- **WHEN** a request is for an action the mandate allows exactly
- **THEN** an `accept` answer is queued for that request, an audit row names the rule id, a trace line appears, and no owner item exists

#### Scenario: Denied command answered automatically
- **WHEN** a request matches a deny rule and has no S5 reason
- **THEN** a `decline` answer is queued, the audit row names the deny rule, and no owner item exists

### Requirement: Owner decisions open one approval and one owner item
For an owner decision, one transaction SHALL create the approval in `pending`, one attention item of kind approval, the task transition to `waiting_approval`, the expiry timer if a TTL is set, and a notification candidate. Each agent request SHALL have its own item with dedupe key `approval:<requestKey>` (protocol, INV-APPROVAL-001); a later request for the same `itemId` replaces the older one (`superseded(newer)`) and re-points the item.

#### Scenario: Push request reaches the owner
- **WHEN** Codex asks to run `git push origin change/X`
- **THEN** after one commit the approval is `pending`, one approval item exists with dedupe key for its request, the task is `waiting_approval`, and a notification candidate exists

#### Scenario: Two requests for the same network destination
- **WHEN** two requests for the same network destination arrive in the same attempt while the first approval is pending, and the owner allows the first
- **THEN** each request has its own item and approval; if Codex clears the second because the first answer unblocked it (CX per-destination rule), the second becomes `superseded(cleared)` and its item leaves the queue; otherwise it stays pending for the owner (or is answered by a matching task grant)

#### Scenario: Owner item created in the applying commit
- **WHEN** the journal record carrying an owner-tier request is applied
- **THEN** the attention item is created in the same commit, with no intermediate event or polling step

### Requirement: Owner items carry lane context and code-enumerated options
Each approval item SHALL name the agent, lane, change id, task, exact action (argv and cwd, file path with diff stat, or host, port and protocol), every reason with its tier, and options: Allow once, Allow for task only for tier 1–2 and only if the agent offers `accept`, and Deny with an optional note; Allow for task SHALL show the exact grant it creates.

#### Scenario: Tier-3 card
- **WHEN** the action is classified credential
- **THEN** the item offers Allow once and Deny, and no Allow for task

#### Scenario: Agent does not offer accept
- **WHEN** the request's `availableDecisions` excludes `accept`
- **THEN** neither Allow once nor Allow for task is offered and the item explains that only Deny is possible

### Requirement: Owner answers route back only to a current request
An owner answer SHALL be applied only if its approval is `pending` and its origin is current: same attempt and generation, request still open on the same connection epoch. Otherwise the approval SHALL become `superseded` with the matching reason, the item superseded, and nothing sent. (INV-APPROVAL-002)

#### Scenario: Answer to a current request
- **WHEN** the owner answers Deny with a note on a pending approval whose origin is current
- **THEN** one commit moves the approval to `sending` and queues one `decline` answer for exactly that requestKey on the attempt's serial key

#### Scenario: Another approval resolving does not supersede a queued answer
- **GIVEN** two pending approvals A and B in one attempt and the owner's answer to A queued with preconditions `{controlVersion, attemptGeneration, mandateVersion, approvalState: sending, requestKey}`
- **WHEN** B resolves first and the task moves `waiting_approval → running → waiting_approval`
- **THEN** `controlVersion` is unchanged, the send gate passes, and exactly one answer is written for A

#### Scenario: Answer after the attempt ended
- **WHEN** the owner answers an approval whose attempt was cancelled
- **THEN** the approval is `superseded(task_ended)` and no answer is queued

#### Scenario: Second answer for the same approval
- **WHEN** a second owner answer arrives for an approval already in `sending`
- **THEN** it is rejected with a typed error and nothing more is queued

### Requirement: Decision mapping for Codex
Allow once SHALL map to `accept`; Allow for task SHALL append an owner grant through `authorization` in the answering commit and map to `accept`; Deny SHALL map to `decline`; cancelling the task SHALL use `turn/interrupt`. `acceptForSession` and exec-policy amendments SHALL never be sent. Only decisions in `availableDecisions` SHALL be sent.

#### Scenario: Allow for task
- **WHEN** the owner chooses Allow for task on a tier-2 network approval for `api.example.com:443`
- **THEN** the answering commit appends a grant for that destination, increments the mandate version, and queues `accept`

#### Scenario: Never session-wide
- **WHEN** any owner answer is encoded for Codex
- **THEN** the encoded decision is `accept` or `decline`, never `acceptForSession` nor an exec-policy amendment

### Requirement: Later matching requests are not asked again
After an Allow for task grant, a later request in the same task whose normalized action matches the grant exactly SHALL be answered automatically, with the grant id as decider, and SHALL create no owner item.

#### Scenario: Same command later in the task
- **WHEN** a grant exists for `curl -sS https://api.example.com/health` in task T and the agent requests the identical command again in T
- **THEN** it is answered `accept` automatically with the grant id in the audit row

#### Scenario: Allow once does not carry over
- **WHEN** the owner chose Allow once for an action and the agent requests the identical action again
- **THEN** a new owner item is created

### Requirement: Acknowledgement from journal order
`request.resolved` SHALL acknowledge our answer only if the journal shows our write for that request before it, moving the approval to `allowed_once`, `allowed_for_task` or `denied`; `item.completed` after our write SHALL also count. The task SHALL return to `running` when no other approval of the attempt is open.

#### Scenario: Answer acknowledged
- **WHEN** the journal holds our `decline` write for request 41 and later `serverRequest/resolved` for 41
- **THEN** the approval moves `sending → denied`, and the later `item/completed` with status declined is recorded as a trace line

#### Scenario: Last open approval resolved
- **WHEN** the acknowledged approval was the attempt's only open approval
- **THEN** the task moves `waiting_approval → running` in the same commit

### Requirement: Requests cleared by the agent
`request.resolved` for a request we did not answer SHALL supersede its approval with reason `cleared`, close its item, and supersede any queued answer for it through the send gate; if the owner had answered but our write did not happen before the clear, the approval SHALL move `sending → superseded(cleared)`.

#### Scenario: Cleared while pending
- **WHEN** Codex sends `serverRequest/resolved` for request 41 while its approval is `pending`
- **THEN** the approval is `superseded(cleared)`, the owner item closes, and no answer is ever sent for 41

#### Scenario: Cleared after the owner answered, before the write
- **WHEN** the owner's answer for request 41 is queued and Codex clears 41 before the answer is marked in flight
- **THEN** the send gate supersedes the queued answer, nothing is written, and the approval moves `sending → superseded(cleared)` (G-13)

### Requirement: Delivery failure and owner-only resend
If the answer cannot be written, or the lane host or agent is lost while the approval is `sending` without an ack, the approval SHALL become `delivery_failed(agent_disconnected)` with a notification candidate. Only an owner command SHALL move it back to `sending`, and only while its request is open on a live connection. (INV-APPROVAL-003)

#### Scenario: Lane host lost while sending
- **WHEN** the lane host is lost while the approval is `sending` and no ack is in the journal
- **THEN** the approval is `delivery_failed(agent_disconnected)` and nothing is resent automatically

#### Scenario: Owner resends after a failed write
- **WHEN** the write failed, the request is still open on a live connection, and the owner chooses resend
- **THEN** the approval moves `delivery_failed → sending` and one new answer is queued

#### Scenario: Resend refused when the request is gone
- **WHEN** the owner chooses resend but the connection epoch of the request is no longer live
- **THEN** the resend is refused with a typed error and the owner is offered to open the lane or re-dispatch

### Requirement: Crash recovery of in-flight answers
After a core restart, an answer effect left in flight SHALL be resolved from the lane journal: our write followed by an ack yields the acknowledged outcome; our write without an ack keeps `sending`; no write on a live lane yields `delivery_failed` and is never resent automatically. (INV-OUTBOX-002)

#### Scenario: Ack arrived while the core was down
- **WHEN** the core crashed with an answer in flight and the journal catch-up shows our write and then `serverRequest/resolved`
- **THEN** the approval reaches its acknowledged outcome and nothing is sent again

#### Scenario: Answer never written
- **WHEN** the core crashed with an answer in flight and the journal shows no write for it
- **THEN** the approval becomes `delivery_failed` and the owner may resend

### Requirement: Core-owned expiry timers
If the agent instance sets an approval TTL, the core SHALL arm a timer when the approval enters `pending`, persist its deadline, and re-arm it after restart. On firing while `pending`, the approval SHALL become `expired(timeout)`, its item superseded, and a `decline` answered if the request is still open (fail closed). (INV-APPROVAL-005)

#### Scenario: Timer fires
- **WHEN** an approval is still `pending` at its deadline on the injected clock
- **THEN** it is `expired(timeout)`, the owner item closes, a `decline` is queued for the open request, and the audit row names the timer as decider

#### Scenario: Timer after the owner answered
- **WHEN** the timer fires after the approval moved to `sending`
- **THEN** nothing changes

#### Scenario: Restart before the deadline
- **WHEN** the core restarts before an approval's deadline
- **THEN** the timer is re-armed from the persisted deadline and fires once

#### Scenario: Answer after expiry
- **WHEN** the owner answers an `expired` approval
- **THEN** the answer is rejected and nothing is sent

### Requirement: Attempt end supersedes open decisions
When an attempt ends (cancelled, failed, done, outcome unknown, or replaced by a new generation), every `pending` approval SHALL become `superseded(task_ended)`, queued answers SHALL be superseded, items closed and timers disarmed; any approval still `sending` without an ack SHALL become `delivery_failed`. (INV-APPROVAL-006)

#### Scenario: Owner cancels while an answer is queued
- **WHEN** the owner cancels the task while an answer for request 41 is queued and not in flight
- **THEN** the queued answer is superseded on the attempt's serial key, nothing reaches the agent, the approval is `superseded(task_ended)`, and `turn/interrupt` follows

#### Scenario: No decision outlives its attempt
- **WHEN** an attempt becomes terminal
- **THEN** a consistency query finds no approval of that attempt in `pending` or `sending` and no open item for it

### Requirement: Newer request for the same item replaces the older one
A new request for an item id whose earlier request is still `pending` in the same attempt SHALL supersede the older approval with reason `newer` and re-point the same owner item to the new request, without a second notification.

#### Scenario: Agent re-requests the same item
- **WHEN** a request for `item_9` arrives while an earlier request for `item_9` is pending
- **THEN** the older approval is `superseded(newer)`, the owner still sees one item, and an answer goes only to the newer request

### Requirement: Re-decision after a mandate change
If a queued automatic or owner answer is superseded only because the mandate version changed, its still-open request SHALL be decided again against the current mandate, never left unanswered and never sent with the stale decision.

#### Scenario: Grant committed while an automatic answer was queued
- **WHEN** an Allow for task grant bumps the mandate version while an automatic `accept` for another request is queued against the old version
- **THEN** the queued answer is superseded, the other request is decided again under the new version, and exactly one answer is sent for it

### Requirement: Questions reach the owner once and the answer returns to the asking lane
Questions from `tt ask` and Codex `item/tool/requestUserInput` SHALL become one question (entity `question`, G-18) and one question item per (attempt, normalized question) with the agent's options, and the task SHALL become `blocked(owner_input)`. The answer SHALL return only to the same lane and generation. Questions are answered only by the owner; `autoResolutionMs` is ignored.

#### Scenario: tt ask answered
- **WHEN** an agent runs `tt ask "Use the staging DB?" --option yes --option no` and the owner chooses yes
- **THEN** the question moves `pending → sending → answered`, the waiting `tt ask` call prints yes, the task returns to `running`, and the item is answered

#### Scenario: Same question asked twice
- **WHEN** the agent asks the same normalized question again in the same attempt while the first is open
- **THEN** no second item is created and both calls receive the one answer

#### Scenario: Caller gone before the answer
- **WHEN** the owner answers after the `tt ask` call timed out
- **THEN** the answer is kept and returned immediately to the next identical `tt ask` from the same attempt

#### Scenario: Codex question cleared
- **WHEN** Codex clears a `requestUserInput` request before the owner answers
- **THEN** the question is `superseded(cleared)`, the question item is superseded and no answer is sent

#### Scenario: Answer for an old generation
- **WHEN** the owner answers a question whose attempt has been replaced by a new generation
- **THEN** nothing is delivered, the question is `superseded(task_ended)` and the item is superseded

#### Scenario: Codex question answer lost with the lane
- **WHEN** the lane host is lost while a Codex question answer is `sending` and no ack is in the journal
- **THEN** the question is `delivery_failed(agent_disconnected)`, nothing is resent automatically, and only the owner's `question.resend` moves it back to `sending` while the request is open on a live connection

### Requirement: Answers containing secrets are not relayed
Owner answers and notes SHALL pass `credentials` redaction before they are stored or sent; an answer that contains a secret SHALL be stored redacted, SHALL NOT be sent, and the owner SHALL be told to use a credential ref instead.

#### Scenario: Owner pastes a token as an answer
- **WHEN** the owner's answer text contains an API key
- **THEN** the stored answer holds a redaction marker, nothing is sent to the lane, and the item stays open with a message naming the credential-ref path

### Requirement: Every decision has an audit row naming its decider
Every allow, deny, escalation to the owner, owner answer, acknowledgement, clear, expiry, supersession and delivery failure SHALL write an audit row with the normalized action and the decider: rule id, grant id, owner, timer, agent, or code path. (INV-APPROVAL-004)

#### Scenario: Audit trail of one approval
- **WHEN** a request is escalated, answered Deny by the owner and acknowledged
- **THEN** three audit rows exist naming the classifier rule, the owner, and the agent acknowledgement

### Requirement: Authorization scope and uncertainty
Automatic answers SHALL be limited to what `authorization` allows or denies under the attempt's mandate and grants; every other request and every question goes to the owner. Any error while deciding, encoding or routing SHALL leave the request with the owner or answered `decline`, never `accept`.

#### Scenario: Encoding error
- **WHEN** an owner Allow once cannot be encoded for the agent
- **THEN** nothing is sent, the approval becomes `delivery_failed`, and an audit row records the error

### Requirement: Critical errors
Each critical error in this requirement's scenarios SHALL never happen, and each SHALL have a test named with its invariant id that fails the run if it occurs.

#### Scenario: Duplicate owner item (INV-APPROVAL-001)
- **WHEN** one requestKey or one (attempt, normalized question) produces two open owner items, including after replay or restart
- **THEN** the critical-error suite fails

#### Scenario: Misrouted or stale answer (INV-APPROVAL-002)
- **WHEN** an answer is written to a request other than the one answered, to a cleared request, to a stale connection epoch or to an ended attempt
- **THEN** the critical-error suite fails

#### Scenario: Automatic resend (INV-APPROVAL-003)
- **WHEN** an answer is written again without an owner resend command
- **THEN** the critical-error suite fails

#### Scenario: Scope breach in the answer (INV-AUTHZ-001, INV-ADAPTER-004)
- **WHEN** an S5 action is accepted without an owner answer, a tier-3 grant is created, or `acceptForSession` or an exec-policy amendment is sent
- **THEN** the critical-error suite fails

#### Scenario: Lost or lingering decision (INV-APPROVAL-005, INV-APPROVAL-006)
- **WHEN** an expired approval later delivers an answer, an owner answer is accepted but neither delivered nor visibly failed, or an approval stays `pending` or `sending` after its attempt ended
- **THEN** the critical-error suite fails

### Requirement: Acceptance metrics
The relay SHALL meet these targets on step-07 replays of the baseline's 27 answered lane questions and 11 grants (`relays.answeredLaneQuestions`, `authorizations.grants`): 0 decisions relayed by hand (baseline `relays.decisionRelays` 42); 0 duplicate owner items; 100% of answers delivered and acknowledged or visibly failed, 0 misrouted; 100% of items name agent, lane, change and exact action; 0 repeat items within a task after Allow for task (baseline 7).

#### Scenario: Replay report
- **WHEN** the U2 acceptance suite replays the baseline-derived fixtures through fake Codex transcripts
- **THEN** it prints each count above with its baseline field, plus events between request and owner item (target 0; baseline median 2, p90 6), and fails if any target is missed
