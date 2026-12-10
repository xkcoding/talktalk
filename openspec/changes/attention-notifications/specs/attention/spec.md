# Spec Delta: attention

## Purpose

Turns every state that needs the owner into exactly one owner-facing item, one count and at most one
notification, routes the owner's answer back to its still-current origin, and guarantees a state that
needs the owner is never silent.

Invariants: INV-ATTN-001, INV-ATTN-002, INV-NOTIFY-001..003 (registered by this change per overview
§10.2) and new INV-ATTN-003, INV-ATTN-004, INV-NOTIFY-004..006. Referenced: INV-APPROVAL-001/-002
(C13), INV-CRED-001 (C3), INV-STORE-001 and INV-OUTBOX-004 (C1), INV-PROTOCOL-002 (C0).

## ADDED Requirements

### Requirement: Attention item model
An attention item SHALL have an id, a kind (`approval`, `question`, `review`, `merge`, `unknown_outcome`, `blocked`, `credential`, `source`), an origin (task, attempt, generation and agent request key; or job and run; or credential), a state (`open`, `answered`, `superseded`), a dedupe key, code-enumerated options, and context naming the agent, the lane or task, the change id and the exact question or normalized action.

#### Scenario: Item carries its context
- **WHEN** an item is created for a pending approval on lane L of change X run by Codex
- **THEN** the stored item names the agent, lane L, change X, attempt and generation, and the normalized action, so a card can be rendered without querying the agent

#### Scenario: Options are enumerated by code
- **WHEN** an item of kind `approval` at tier 3 is created
- **THEN** its options are exactly those code allows for that tier (no "Allow for task") and a free-text option exists only for kinds that declare it

#### Scenario: Stored text is redacted
- **WHEN** a question text containing a string matching a secret pattern becomes an item
- **THEN** the stored question has the secret redacted

### Requirement: Item lifecycle is atomic with its origin
An item SHALL be created in the same transaction as the transition that puts its origin in a state needing the owner, and SHALL be closed (`answered` or `superseded`) in the same transaction as the transition that takes it out (INV-ATTN-003). An open item exists if and only if its origin is in such a state.

#### Scenario: Needs-owner state creates its item
- **WHEN** a task moves to `waiting_approval`
- **THEN** one open item of kind `approval` exists in the same committed transaction, and a fault injected at every statement of that transaction leaves either both or neither

#### Scenario: Leaving the state closes the item
- **WHEN** the agent clears its request and the approval becomes `superseded(cleared)`
- **THEN** the item becomes `superseded` in the same transaction and the needs-you count drops by one

#### Scenario: Navigational kinds close with their origin
- **WHEN** an item of kind `review` exists and the owner accepts the task through the domain command
- **THEN** the item becomes `answered` with decider `owner` without an `attention.answer` command

#### Scenario: Unclassifiable origin is never dropped
- **WHEN** a transition into a needs-owner state has an origin the classifier cannot map to a kind
- **THEN** an item of kind `blocked` with a generic code-composed summary and a link to the origin is created and the case is audited

### Requirement: One open item per dedupe key
At most one item SHALL be open for a dedupe key (INV-ATTN-002). A repeated signal for the same key SHALL return the existing item and create no second item, including after journal replay or core restart. After an item for a key is closed, a new signal for the key creates a new item.

#### Scenario: Replay does not duplicate
- **WHEN** the same agent request is applied twice (journal replay)
- **THEN** one open item exists and the second application reports the existing item

#### Scenario: Concurrent creation
- **WHEN** two commands for the same dedupe key race
- **THEN** exactly one item is created (CAS on the key) and the loser gets the winner's id

#### Scenario: Re-ask after an answer
- **WHEN** an agent asks the same question text again after the first item was answered
- **THEN** a new item is created and it references the earlier item so the shell can show that it was asked before

#### Scenario: Different keys stay separate
- **WHEN** two lanes ask the same normalized action
- **THEN** two items exist, one per lane, because the dedupe key includes the request identity

### Requirement: Answers are applied only to a current origin
An answer SHALL be applied only if the item is open and its origin is still current according to the origin owner's resolver: same attempt and generation, and the agent request still open on the same connection epoch. Otherwise the item SHALL become `superseded`, nothing SHALL be enqueued, and the command result SHALL say why (INV-ATTN-004).

#### Scenario: Current origin
- **WHEN** the owner answers an open approval item whose request is still open
- **THEN** in one transaction the item becomes `answered`, an audit row names the owner as decider, and one delivery effect with its preconditions is enqueued

#### Scenario: Stale generation
- **WHEN** the owner answers an item whose attempt has moved to a newer generation
- **THEN** the item becomes `superseded(task_ended)`, no effect is enqueued, and the result is `superseded`

#### Scenario: Agent resolved it first
- **WHEN** the request was cleared by the agent before the answer arrived
- **THEN** the item is `superseded(cleared)` and nothing is sent

#### Scenario: Unknown option
- **WHEN** an answer names an option that is not in the item's enumerated options
- **THEN** it is rejected with a typed error and the item stays open

### Requirement: Answers are idempotent and single-resolution
`attention.answer` SHALL be processed once per `commandId`. A second answer to an item that is no longer open SHALL return the original outcome and enqueue nothing. Concurrent answers from two surfaces SHALL resolve to exactly one.

#### Scenario: Duplicate command
- **WHEN** the same `commandId` is delivered twice (client resend after reconnect)
- **THEN** the receipt returns the first result and one effect exists

#### Scenario: Two windows answer
- **WHEN** two different commands answer one open item at the same time
- **THEN** one is applied and the other receives `already_resolved` with the applied answer

### Requirement: The owner resolves; nothing answers for them
No timer, Bot or model SHALL answer an item. `autoResolutionMs` or similar hints from an agent SHALL be ignored. An item that cannot be delivered after an answer SHALL be reopened only through the origin owner's delivery-failure path and SHALL keep its id and dedupe key.

#### Scenario: Agent timeout hint
- **WHEN** a question carries a timeout hint from the agent
- **THEN** the item stays open past that time and no answer is generated

#### Scenario: Undeliverable answer
- **WHEN** an approval answer ends in `delivery_failed(agent_disconnected)`
- **THEN** the same item returns to `open` with a reason, one notification candidate exists for that event, and nothing is resent until the owner acts

### Requirement: One needs-you count from one query
The needs-you count SHALL be the number of open items, computed by one query. Rail, dock badge and notification suppression SHALL read that value and no other source (INV-ATTN-001). The badge SHALL show the number capped at `99+` and SHALL not clear to zero while the core is unreachable.

#### Scenario: Surfaces agree
- **WHEN** 3 items are open
- **THEN** the rail shows 3, the dock badge shows 3 and the query returns 3, and when one closes all three change in the same snapshot

#### Scenario: Core disconnected
- **WHEN** the shell loses the core with 2 open items
- **THEN** the badge keeps 2, the rail shows the stale stamp, and no notification is posted from stale data

#### Scenario: Cap
- **WHEN** 120 items are open
- **THEN** the badge shows `99+` and the query still returns 120

#### Scenario: Failed tasks are not counted
- **WHEN** a task becomes `failed(tests)`
- **THEN** a notification candidate exists but the count is unchanged, and the task row shows the error state

### Requirement: Notification candidates follow the registry
For every committed transition into a state whose registry entry has `notify: true` and whose `notifyWhen` predicate holds, the core SHALL create exactly one notification candidate in the same transaction, keyed `(entity, id, state, since)` (INV-NOTIFY-001). It SHALL create none for a state with `notify: false` (INV-NOTIFY-003). Predicates are code-defined; an unknown predicate SHALL notify and raise an audit warning.

#### Scenario: Registry-driven completeness
- **WHEN** a synthetic transition is committed into every registry state with `notify: true`, including `job.failed`, `job.late`, `job.needs_owner` and `source.auth_expired`
- **THEN** each produces exactly one candidate and every state with `notify: false` produces none

#### Scenario: Conditional notification
- **WHEN** a task becomes `blocked(dependency)`
- **THEN** no candidate is created; for `blocked(owner_input)` or `blocked(merge_conflict)` one is created

#### Scenario: Merge waiting notifies once when CI is green
- **WHEN** a task is in `awaiting_merge` and the PR observation first reports checks green
- **THEN** one candidate is created for that event and no candidate is created on entering `awaiting_merge` or on later green observations

#### Scenario: Replay creates no second candidate
- **WHEN** the transition's command is delivered twice
- **THEN** one candidate exists

#### Scenario: Silent-failure shapes from the baseline
- **WHEN** synthetic transitions model a job delivered but not seen, a run that never started (`job.late(core_down)`), and a run stopped on a human step (`job.needs_owner(captcha)`)
- **THEN** each yields an item or a candidate, so none is silent

### Requirement: Candidate lifecycle and single poster
A candidate SHALL be `pending`, then `claimed` by exactly one poster (compare-and-set), then `posted`; or `suppressed` or `expired`. A candidate SHALL expire, and not be posted, once its entity has left the state (INV-NOTIFY-005). At most one poster SHALL claim a candidate (INV-NOTIFY-004), whether it is the open shell or the closed-shell path of C15.

#### Scenario: Two posters race
- **WHEN** the shell and a closed-shell poster claim the same candidate
- **THEN** one claim succeeds and the other posts nothing

#### Scenario: Handled before posting
- **WHEN** the owner accepts a task through another surface before the candidate is claimed
- **THEN** the candidate becomes `expired` and no notification is posted

#### Scenario: Posted candidate is not re-posted
- **WHEN** the shell restarts and reconnects after posting
- **THEN** the snapshot shows the candidate as `posted` and nothing is posted again

#### Scenario: Claim lease lost
- **WHEN** a poster claims a candidate and never reports a result
- **THEN** the claim lapses after its lease and the candidate returns to `pending`, and a later post reuses the notification identifier so macOS replaces rather than duplicates

### Requirement: Notification content
A notification SHALL be composed from code-owned templates, the entity's display name, the registry label and reason text, and ids. It SHALL NOT contain agent-authored text (messages, command lines, question text, file contents) and SHALL pass the redaction filter (INV-NOTIFY-002, INV-NOTIFY-006). It SHALL be in Simplified Chinese (D-016).

#### Scenario: Approval notification
- **WHEN** a candidate for `task.waiting_approval` on change X is composed
- **THEN** the title names change X and the body is the registry label `等你审批` plus a code-owned phrase, and the agent's command line is absent

#### Scenario: Secret-like change name
- **WHEN** a display name matches a secret pattern
- **THEN** the redaction filter alters it and the notification is still produced

#### Scenario: No repeat text
- **WHEN** the same event is re-delivered
- **THEN** the identical identifier is used so no second banner appears

### Requirement: Shell posting while the shell is open
While the shell is running, the poster SHALL claim and post a pending candidate unless the window is focused and the item is visible, in which case the candidate becomes `suppressed`. It SHALL post at most one notification per event, none for progress or informational changes, and never a toast. When the macOS permission is denied or not yet granted it SHALL show the permission-denied banner with a button to the right System Settings pane and SHALL NOT drop the candidate.

#### Scenario: Window not focused
- **WHEN** a candidate arrives and the window is not focused
- **THEN** one notification is posted and the candidate is `posted`

#### Scenario: Focused and visible
- **WHEN** the window is focused and the item's card is on screen
- **THEN** no notification is posted and the candidate is `suppressed`

#### Scenario: Focused but item elsewhere
- **WHEN** the window is focused but the item is not visible
- **THEN** one notification is posted

#### Scenario: Permission denied
- **WHEN** macOS notification permission is denied
- **THEN** the banner appears, the candidate stays `pending` (no post, no loss), the count and badge still show the item, and granting permission posts the still-relevant candidates once

#### Scenario: Click
- **WHEN** the owner clicks a posted notification
- **THEN** the app comes forward showing the needs-you queue with the oldest open item selected, because the desktop plugin cannot deliver a per-item click

### Requirement: Critical errors
The listed failures SHALL never happen and SHALL be caught by tests. Each is a scenario below.

#### Scenario: A needs-owner state without an item
- **WHEN** any transition enters a needs-owner state
- **THEN** an open item exists in the same transaction (INV-ATTN-003)

#### Scenario: Duplicate owner-facing item
- **WHEN** a request is replayed or raced
- **THEN** one item exists (INV-ATTN-002, INV-APPROVAL-001)

#### Scenario: Answer to a stale origin
- **WHEN** the origin is not current
- **THEN** nothing is sent (INV-ATTN-004)

#### Scenario: Counts disagree
- **WHEN** any state changes
- **THEN** rail, dock and query show the same number (INV-ATTN-001)

#### Scenario: Notification leaks or repeats
- **WHEN** candidates are produced for any event
- **THEN** no notification contains agent text or a secret, none exists for a `notify: false` state, and none repeats for one `(entity, id, state, since)` (INV-NOTIFY-001..003, INV-NOTIFY-006)

#### Scenario: Registry test
- **WHEN** the suite runs
- **THEN** every invariant id of this spec is registered and named in a test title

### Requirement: Acceptance metrics
Acceptance SHALL be measured as counts and rates on the U2 and U5 eval inventories (`B:evalInventory`) and on synthetic registry transitions, never as human time. Baseline: median 2 and p90 6 coordinator events before a lane question was noticed, 42 relays, 25 repeat asks across lanes, 7 within a lane, 3 silent digest failures, 55 manual polls.

#### Scenario: Targets
- **WHEN** the 27 historical answered lane questions are replayed through fake-agent transcripts
- **THEN** 27 of 27 produce an open item in the same commit as `waiting_approval` or `blocked(owner_input)` (events to notice 0, baseline median 2), 0 produce a second item, 0 answers reach a stale origin, and 27 of 27 items name agent, lane and change (baseline: not logged)

#### Scenario: Notification completeness and exclusivity
- **WHEN** every `notify: true` registry state is entered once and every `notify: false` state once
- **THEN** candidates number exactly the count of `notify: true` entries, 0 notifications contain agent text over 100 randomized fixtures, 3 of 3 baseline silent-failure shapes are non-silent, and count equals open items on 100 of 100 randomized event sequences

#### Scenario: Owner polling replaced
- **WHEN** the Slice 1 golden journey runs
- **THEN** the owner learns of every approval, question, review and merge state from an item or notification, and the journey contains 0 owner-initiated progress asks
