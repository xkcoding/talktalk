# Spec Delta: attention

## Purpose

Turns every state that needs the owner into exactly one owner-facing item, one count and at most one
notification, routes the owner's answer back to its still-current origin, and guarantees a state that
needs the owner is never silent. Every notification is posted by the notifier helper through the
`NotificationPoster` port (spike S5, option (d); the real poster is C15); suppression is decided in
the core from the shell's `presence` reports.

Invariants: INV-ATTN-001, INV-ATTN-002, INV-NOTIFY-001..003 (registered by this change per overview
§10.2) and new INV-ATTN-003, INV-ATTN-004, INV-NOTIFY-004..006. Referenced: INV-APPROVAL-001/-002
(C13), INV-CRED-001 (C3), INV-STORE-001 and INV-OUTBOX-004 (C1), INV-PROTOCOL-002 (C0),
INV-CLOSED-001 (C15).

## ADDED Requirements

### Requirement: Attention item model
An attention item SHALL have an id, a kind (`approval`, `question`, `review`, `merge`, `unknown_outcome`, `blocked`, `credential`, `source`), an origin (task, attempt, generation and agent request key; or job and run; or credential), a state (`open`, `answered`, `superseded`), a dedupe key, code-enumerated options, and context naming the agent, the lane or task, the change id and the exact question or normalized action.

#### Scenario: Item carries its context
- **WHEN** an item is created for a pending approval on lane L of change X run by Codex
- **THEN** the stored item names the agent, lane L, change X, attempt and generation, and the normalized action, so a card can be rendered without querying the agent

#### Scenario: Options are enumerated by code
- **WHEN** an item of kind `approval` at tier 3 is created
- **THEN** its options are exactly those code allows for that tier (no "Allow for task") and a free-text option exists only for kinds that declare it

#### Scenario: Question items carry the question entity
- **WHEN** an agent question (Codex `item/tool/requestUserInput` or `tt ask`) becomes an item
- **THEN** the item has kind `question`, dedupe key `question:<attemptId>:<sha256 of the normalized text>`, and its display state is the `question` entity (G-18, approved by the owner 2026-12-10 in protocol) starting at `question.pending`

#### Scenario: Stored text is redacted
- **WHEN** a question text containing a string matching a secret pattern becomes an item
- **THEN** the stored question has the secret redacted

### Requirement: Item lifecycle is atomic with its origin
An item SHALL be created in the same transaction as the transition that puts its origin in a state needing the owner, and SHALL be closed (`answered` or `superseded`) in the same transaction as the transition that takes it out (INV-ATTN-003). An open item exists if and only if its origin is in such a state.

#### Scenario: Needs-owner state creates its item
- **WHEN** a task moves to `waiting_approval`
- **THEN** one open item of kind `approval` exists in the same committed transaction, and a fault injected at every statement of that transaction leaves either both or neither

#### Scenario: Question pending creates its item
- **WHEN** a `question` row enters `pending`
- **THEN** one open item of kind `question` exists in the same committed transaction, and the item closes in the transaction that moves the question to `answered` or `superseded` (`task_ended` or `cleared`)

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

#### Scenario: Shared request in one observer round
- **WHEN** a task enters `waiting_approval` and its approval enters `pending` in the same write set
- **THEN** one item points to the explicit approval, independently of the order of the two writes

#### Scenario: Shared request across commits
- **WHEN** a task creates an approval item before its explicit approval row arrives
- **THEN** the explicit approval takes over the existing item's subject, origin, options and display state by request key, while preserving the item id and request candidate key; answers, sending and delivery failure follow the approval and no second post is made. An unposted candidate follows the approval origin too, so settling it expires the candidate even while its task mirror waits

#### Scenario: Approval settles before its task mirror
- **WHEN** an approval is decided through its domain owner or expires while the task remains `waiting_approval` for the same request key
- **THEN** its item closes without a successor from the task mirror; a genuinely new request key can create another item

#### Scenario: Atomic clear and re-ask
- **WHEN** one question is cleared and a successor for the same key enters `pending` in one write set
- **THEN** the old item closes and one new open item links to it, independently of write order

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
- **THEN** the item becomes `superseded` (approval or question reason `task_ended`), no effect is enqueued, and the result is error `stale_origin`

#### Scenario: Agent resolved it first
- **WHEN** the request was cleared by the agent before the answer arrived
- **THEN** the item is `superseded(cleared)` and nothing is sent

#### Scenario: Unknown option
- **WHEN** an answer names an option that is not in the item's enumerated options
- **THEN** it is rejected with error `invalid_args` and the item stays open

### Requirement: Answers are idempotent and single-resolution
`attention.answer` SHALL be processed once per `commandId`. A second answer to an item that is no longer open SHALL return the original outcome and enqueue nothing. Concurrent answers from two surfaces SHALL resolve to exactly one.

#### Scenario: Duplicate command
- **WHEN** the same `commandId` is delivered twice (client resend after reconnect)
- **THEN** the receipt returns the first result and one effect exists

#### Scenario: Two windows answer
- **WHEN** two different commands answer one open item at the same time
- **THEN** one is applied and the other receives error `stale_origin`, and nothing else is enqueued

### Requirement: The owner resolves; nothing answers for them
No timer, Bot or model SHALL answer an item. `autoResolutionMs` or similar hints from an agent SHALL be ignored. An item that cannot be delivered after an answer SHALL be reopened only through the origin owner's delivery-failure path and SHALL keep its id and dedupe key.

#### Scenario: Agent timeout hint
- **WHEN** a question carries a timeout hint from the agent
- **THEN** the item stays open past that time and no answer is generated

#### Scenario: Undeliverable answer
- **WHEN** an approval or question answer ends in `delivery_failed(agent_disconnected)`
- **THEN** the same item returns to `open` with a reason, one notification candidate exists for that event, and nothing is resent until the owner acts (`approval.resend` or `question.resend`)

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
For every committed transition into a state whose registry entry has `notify: true` and whose `notifyWhen` predicate holds, the core SHALL create exactly one notification candidate in the same transaction, keyed by its attention item when present (shared-request leader), otherwise by the origin event (INV-NOTIFY-001). It SHALL create none for a state with `notify: false` (INV-NOTIFY-003). Predicates are code-defined; an unknown predicate SHALL notify and raise an audit warning.

#### Scenario: Registry-driven completeness
- **WHEN** a synthetic transition is committed into every registry state with `notify: true`, including `question.pending` and `question.delivery_failed` (G-18), `job.failed`, `job.late`, `job.needs_owner` and `source.auth_expired`
- **THEN** each isolated event produces exactly one candidate; a task/approval mirror pair for one request produces one item, one candidate and one post, and every state with `notify: false` produces none

#### Scenario: Conditional notification
- **WHEN** a task becomes `blocked(dependency)`
- **THEN** no candidate is created; for `blocked(owner_input)`, `blocked(merge_conflict)` or `blocked(remote_diverged)` (G-16) one is created

#### Scenario: Merge waiting notifies once when CI is green or failed
- **WHEN** a task is in `awaiting_merge` and the PR observation first reports checks green, or the task takes reason `ci_failed` (G-15)
- **THEN** one candidate is created per changed green/failed outcome in the episode (including green → failed → green and green → pending/unknown → green), keyed with its monotonic observation version, and no candidate is created on entering `awaiting_merge` with CI pending or on later identical observations

#### Scenario: Same-millisecond re-entry
- **WHEN** an origin leaves and re-enters a notifying state without advancing the wall clock
- **THEN** its durable per-origin episode sequence advances and a new candidate can post; the sequence survives deletion and restart

#### Scenario: Replay creates no second candidate
- **WHEN** the transition's command is delivered twice
- **THEN** one candidate exists

#### Scenario: Silent-failure shapes from the baseline
- **WHEN** synthetic transitions model a job delivered but not seen, a run that never started (`job.late(core_down)`), and a run stopped on a human step (`job.needs_owner(captcha)`)
- **THEN** each yields an item or a candidate, so none is silent

### Requirement: Candidate lifecycle and single poster
A candidate SHALL be `pending`, then `claimed` by the core's notification worker (CAS with a lease), then `posted`; or `suppressed` or `expired` once its entity has left the state (INV-NOTIFY-005). At most one claim SHALL be live per candidate (INV-NOTIFY-004). The worker SHALL post only through the `NotificationPoster` port, with the candidate key as identifier, and SHALL record the port's result. No shell-side poster exists.

#### Scenario: Port results recorded
- **WHEN** the port returns any of `posted`, `permission_denied`, `permission_not_determined`, `poster_unavailable`, `poster_timeout`, `failed`
- **THEN** the candidate records that result in the worker's transaction and the identifier passed was the candidate key

#### Scenario: Two workers race
- **WHEN** two worker iterations claim the same candidate concurrently
- **THEN** one claim succeeds and the other posts nothing

#### Scenario: Posting failures are bounded and recorded
- **WHEN** the port returns `failed`, `poster_timeout` or `poster_unavailable` three times for one candidate
- **THEN** retries use exponential backoff (1 second then 2 seconds), no fourth attempt is made automatically, and the candidate becomes `exhausted` with its last reason. The needs-you committed view exposes a delivery issue and annotates the item with code-owned failure wording. `poster_unavailable` candidates wait durably until C15 signals poster availability, which resets the attempt budget

#### Scenario: Handled before posting
- **WHEN** the owner accepts a task through another surface before the candidate is claimed
- **THEN** the candidate becomes `expired` and no notification is posted

#### Scenario: Predicate changes before posting
- **WHEN** a green CI candidate waits and CI is pending or failed before posting
- **THEN** the old green candidate expires without a post; both the predicate and outcome are rechecked

#### Scenario: Posted candidate is not re-posted
- **WHEN** the core restarts after a candidate was recorded `posted`
- **THEN** nothing is posted again for that candidate

#### Scenario: Claim lease lost
- **WHEN** the worker claims a candidate and never records a result (crash)
- **THEN** the claim lapses after its lease and the candidate returns to `pending`, and a later post reuses the notification identifier so macOS replaces rather than duplicates

### Requirement: Notification content
A notification SHALL be composed from code-owned templates, the entity's display name, the registry label and reason text, and ids. It SHALL NOT contain agent-authored text (messages, command lines, question text, file contents) and SHALL pass the redaction filter (INV-NOTIFY-002, INV-NOTIFY-006). It SHALL be in Simplified Chinese (D-016).

#### Scenario: Approval notification
- **WHEN** a candidate for `task.waiting_approval` on change X is composed
- **THEN** the title names change X and the body is the registry label `等你审批` plus a code-owned phrase, and the agent's command line is absent

#### Scenario: Agent prose in a title input
- **WHEN** a title input contains free-form agent prose rather than a validated change identifier
- **THEN** the title uses a code-owned fallback and neither the title nor body includes that prose

#### Scenario: Secret-like change name
- **WHEN** a display name matches a secret pattern
- **THEN** the redaction filter alters it and the notification is still produced

#### Scenario: No repeat text
- **WHEN** the same event is re-delivered
- **THEN** the identical identifier is used so no second banner appears

### Requirement: Suppression decided in the core from shell presence
The worker SHALL finally suppress a candidate once a connected shell reports it focused and visible in a presence frame less than 30 seconds old: the owner has seen this event. Later focus changes, stale frames or worker restarts SHALL NOT post that candidate. Stale or unconfirmed visibility SHALL NOT finalize suppression; the candidate remains eligible to post. The shell SHALL refresh presence and retry failed sends. Only real candidate state changes SHALL be persisted; timer ticks SHALL NOT rewrite suppressed candidates. No shell-side notification or toast is allowed.

#### Scenario: Freshness and retry
- **WHEN** the shell is connected
- **THEN** it sends presence on focus/visibility changes and every 10 seconds, retries failures after 1 second using the latest state, and a frame aged 30 seconds cannot suppress a candidate that the core has not already confirmed as seen

#### Scenario: Window not focused
- **WHEN** a candidate is claimed and the latest presence is `focused: false`
- **THEN** one notification is posted through the port and the candidate is `posted`

#### Scenario: Focused and visible
- **WHEN** the latest presence is `focused: true`, less than 30 seconds old, and lists the item's entity id
- **THEN** no notification is posted and the candidate is finally `suppressed`

#### Scenario: Seen then switch apps
- **WHEN** a candidate was suppressed from fresh focused visibility and the owner switches apps or the worker restarts
- **THEN** no banner is posted for that event and timer ticks create no candidate versions or audit rows

#### Scenario: Hung shell before confirmation
- **WHEN** the shell stops reporting and its presence reaches the 30-second bound before the core confirms the candidate as seen
- **THEN** that stale presence cannot suppress and the eligible candidate posts

#### Scenario: Shared approval visibility identity
- **WHEN** a shell renders a shared approval card
- **THEN** it registers both the task subject (`origin.taskId`) and the explicit approval subject once known; before approval arrival it registers the task alone. Same-commit, task-first and approval-first arrivals all suppress one candidate for the same request. Attention-item ids are not state-entity presence ids

#### Scenario: Focused but item elsewhere
- **WHEN** the latest presence is `focused: true` and does not list the item's entity id
- **THEN** one notification is posted

#### Scenario: Shell closed
- **WHEN** no shell is connected
- **THEN** every claimed candidate that has not expired is posted through the port

### Requirement: Notification permission state, banner and onboarding
The shell SHALL show the permission banner (button to the System Settings notifications pane) while `settings.notificationPermission` is `denied` or `not_determined`, and SHALL ask for permission only from an onboarding step, through the injected `NotifierRequestPort` (C15's `notifier_request`). Meanwhile the worker SHALL keep candidates `pending` without consuming attempts, and post each still-relevant one once when permission becomes `authorized` or `provisional`.

#### Scenario: Permission denied
- **WHEN** `notificationPermission` is `denied`
- **THEN** the banner appears, candidates stay `pending` (no post, no loss), the count and badge still show the items, and granting permission posts the still-relevant candidates once

#### Scenario: Permission source restarts
- **WHEN** a new permission source epoch reports authorization with a lower revision
- **THEN** each still-relevant pending candidate posts once; revisions are compared only within the same source epoch

#### Scenario: Onboarding request
- **WHEN** the owner reaches the notification step of onboarding and presses its action
- **THEN** the step calls the `NotifierRequestPort` once, waits for the answer, and the core asks nothing from the background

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
- **THEN** no notification contains agent text or a secret, none exists for a `notify: false` state, and none repeats for one item/origin episode and CI outcome event (INV-NOTIFY-001..003, INV-NOTIFY-006)

#### Scenario: Registry test
- **WHEN** the suite runs
- **THEN** every invariant id of this spec is registered and named in a test title

### Requirement: Acceptance metrics
Acceptance SHALL be measured as counts and rates on the U2 and U5 eval inventories (`B:evalInventory`) and on synthetic registry transitions, never as human time. Baseline: median 2 and p90 6 coordinator events before a lane question was noticed, 42 relays, 25 repeat asks across lanes, 7 within a lane, 3 silent digest failures, 55 manual polls.

#### Scenario: Targets
- **WHEN** 27 synthetic fake-agent transcripts derived only from the committed U2 aggregates are replayed (owner direction 2026-12-11; no private historical transcripts)
- **THEN** 27 of 27 produce an open item in the same commit as `waiting_approval`, `question.pending` (G-18) or `blocked(owner_input)` (events to notice 0, baseline median 2), 27 candidates and 27 posts are observed with zero duplicate items/candidates/posts, 0 answers reach a stale origin, and 27 of 27 items name agent, lane and change (baseline: not logged)

#### Scenario: Notification completeness and exclusivity
- **WHEN** every `notify: true` registry state is entered once and every `notify: false` state once
- **THEN** candidates number exactly the count of distinct notifying events after shared-request deduplication, 0 notifications contain agent text over 100 randomized fixtures, 3 of 3 baseline silent-failure shapes are non-silent, and count equals open items on 100 of 100 randomized event sequences

#### Scenario: Owner polling replaced
- **WHEN** the Slice 1 golden journey runs
- **THEN** the owner learns of every approval, question, review and merge state from an item or notification, and the journey contains 0 owner-initiated progress asks

#### Scenario: Suppression decided in the core
- **WHEN** 100 randomized sequences of presence frames and candidates run against the worker with a fake poster
- **THEN** a candidate is posted exactly when no connected shell is focused with its entity visible, 100 of 100, and the fake poster receives 0 calls from any shell path
