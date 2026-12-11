# protocol Specification

## Purpose

Defines the one vocabulary shared by the core, the shell, the lane hosts and the `tt` CLI: display states with their transitions, reasons and notification semantics (mirrored by `design/system/status.json`), identifiers, the three wire channels, the error model, the client transport library contract, and the invariant registry with its meta-test rule.

## Requirements

### Requirement: Single source of state vocabulary
The protocol package SHALL be the only place where display entities, their states, allowed transitions, reason codes, per-state notification semantics and risk tiers are defined. Core and shell code SHALL import these names from it; `status.json` keeps only visual data (label, glyph, kind, placement, timing) and mirrors the keys.

#### Scenario: A state name outside the table is rejected at the boundary
- **WHEN** any decoder of the protocol receives a row or message whose `state` or `reason` is not in the table for its entity
- **THEN** decoding fails with error code `malformed_frame` and the value is not applied

#### Scenario: Types are derived from the table
- **WHEN** a state is added to or removed from the protocol table
- **THEN** the derived entity, state and reason types change with it and code using a removed name fails `tsc --noEmit`

### Requirement: Display entity set and owners
The table SHALL contain exactly these entities with these owners: `bot`, `conversation`, `task`, `step`, `approval`, `question`, `job`, `source`, `file`, `credential`, `agent` (owner `core`) and `core` (owner `shell`). Entity `question` is gap G-18, approved by the owner 2026-12-10 at sign-off. Only the shell transport may set `core.*`; only the core may set every other entity.

#### Scenario: Entity list
- **WHEN** the table's entity ids are listed
- **THEN** the result is exactly `{bot, conversation, task, step, approval, question, job, source, file, credential, agent, core}` and `core` is the only entity with owner `shell`

#### Scenario: Core never emits a shell-owned state
- **WHEN** a row for entity `core` arrives on the owner channel from the core
- **THEN** the client library rejects it as `malformed_frame`

### Requirement: Task states and transitions
Entity `task` SHALL have exactly 12 states and these allowed transitions; every pair not listed is forbidden. The table is kind-agnostic; kind-specific limits (a `change` task reaches `done` only through `finalizing`, INV-DISPATCH-001) belong to capability `dispatch`.

#### Scenario: Allowed task transitions
- **WHEN** the allowed targets of each task state are listed
- **THEN** they are exactly:
  - `queued` → `running`, `cancelled`, `failed`, `outcome_unknown`
  - `running` → `waiting_approval`, `blocked`, `verifying`, `failed`, `cancelled`, `outcome_unknown`
  - `waiting_approval` → `running`, `failed`, `cancelled`, `outcome_unknown`
  - `blocked` → `running`, `failed`, `cancelled`, `outcome_unknown`
  - `verifying` → `awaiting_review`, `done`, `failed`, `outcome_unknown`, `running`, `cancelled`
  - `awaiting_review` → `done`, `running`, `failed`, `finalizing`, `cancelled`, `verifying`
  - `finalizing` → `awaiting_merge`, `done`, `blocked`, `verifying`, `failed`, `outcome_unknown`, `awaiting_review`
  - `awaiting_merge` → `finalizing`, `failed`, `running`, `cancelled`
  - `failed` → `queued`
  - `outcome_unknown` → `done`, `failed`, `queued`, `awaiting_review`
  - `done`, `cancelled` → none (terminal)

#### Scenario: Gap provenance of the task additions
- **WHEN** the task transitions are compared with the `status.json` of 2026-12-10
- **THEN** the additions are exactly `finalizing` with `awaiting_review → finalizing`, `finalizing → awaiting_merge | done | blocked`, `awaiting_merge → finalizing` (G-1); state `awaiting_merge` (G-8); and `queued → failed`, `queued → outcome_unknown`, `blocked → outcome_unknown`, `verifying → running | cancelled`, `awaiting_review → cancelled | verifying`, `finalizing → verifying | failed | outcome_unknown | awaiting_review`, `awaiting_merge → failed | running | cancelled`, `outcome_unknown → awaiting_review` (G-14); no existing transition is removed

### Requirement: Task reason codes
Task reasons SHALL be exactly: `blocked`: `dependency`, `owner_input`, `merge_conflict`, `remote_diverged`; `failed`: `tests`, `agent_exit`, `agent_start`, `pr_closed`, `timeout`; `awaiting_merge`: `ci_failed`; `outcome_unknown`: `lost_contact`, `lane_host_lost`, `verify_unclear`, `archive_unconfirmed`, `setup_unconfirmed`. Every other task state SHALL carry no reason.

#### Scenario: Meaning of each unknown-outcome reason
- **WHEN** the core moves a task to `outcome_unknown`
- **THEN** the reason is `lane_host_lost` if the lane host is gone while an agent turn or a send to the agent was in progress, `lost_contact` if only the agent process exited or closed its stdio (lane host alive) while a turn or send was in progress, `verify_unclear` if an owner-approved external check ended unclear, `archive_unconfirmed` if the archive probe was inconclusive, and `setup_unconfirmed` if lane setup (worktree, lane host) crashed or was interrupted while the task was still `queued` and the probe cannot confirm whether the worktree and lane exist; a lost agent with no turn or send in progress gives `failed(agent_exit)` instead (overview §8.2)

#### Scenario: Setup crash with an inconclusive probe
- **WHEN** the core restarts while a `queued` task's lane setup was in flight and the worktree probe can neither confirm nor rule out the worktree and lane host
- **THEN** the task moves `queued → outcome_unknown` with reason `setup_unconfirmed` (G-14); nothing is re-created automatically, and only the owner resolves it with `task.resolveUnknown` (P5, INV-OUTBOX-002)

#### Scenario: Meaning of the start and close reasons
- **WHEN** the core moves a task to `failed`
- **THEN** the reason is `agent_start` if the lane (worktree, lane host or agent process) could not be started, `pr_closed` if the pull request was closed unmerged, `timeout` if a deadline set by the task's mandate passed, `agent_exit` if the agent exited with no turn or send in progress (for example while only blocked on the owner), and `tests` if verification failed with no fix round left

#### Scenario: Remote branch diverged
- **WHEN** finalize finds the remote lane branch moved to a commit talktalk did not push
- **THEN** the task moves `finalizing → blocked` with reason `remote_diverged` (G-16), and the owner is notified

#### Scenario: CI failed after acceptance
- **WHEN** the pull request's checks fail while the task is `awaiting_merge`
- **THEN** the task stays `awaiting_merge` with reason `ci_failed` (G-15), and the owner's send-back moves it `awaiting_merge → running`

#### Scenario: Owner accepts evidence of an unknown outcome
- **WHEN** the owner resolves an `outcome_unknown` task whose automatically collected evidence passed for the current candidate (overview §12.1 Q9)
- **THEN** the allowed move is `outcome_unknown → awaiting_review` (G-14); `outcome_unknown → done` stays in the table for kinds without a merge step

#### Scenario: Reason on a state that has none
- **WHEN** a task row has state `running` and a non-empty `reason`
- **THEN** decoding fails with `malformed_frame`

### Requirement: Approval states and transitions
Entity `approval` SHALL have states `pending`, `sending`, `allowed_once`, `allowed_for_task`, `denied`, `expired`, `superseded`, `delivery_failed` with the transitions and reasons below; `allowed_once`, `allowed_for_task`, `denied`, `expired` and `superseded` are terminal.

#### Scenario: Allowed approval transitions and reasons
- **WHEN** the approval table is listed
- **THEN** `pending` → `sending`, `expired`, `superseded`; `sending` → `allowed_once`, `allowed_for_task`, `denied`, `delivery_failed`, `superseded`; `delivery_failed` → `sending`; reasons are `expired`: `timeout`, `superseded`: `newer`, `task_ended`, `cleared`, `delivery_failed`: `agent_disconnected`

#### Scenario: Superseded while sending
- **WHEN** the agent clears its request, or the owner cancels the task, after the owner answered but before the answer was marked `in_flight`
- **THEN** the only allowed move is `sending → superseded` with reason `cleared` or `task_ended` respectively (G-10 reason, G-13 transition)

### Requirement: Question states and transitions
Entity `question` (G-18, approved by the owner 2026-12-10) SHALL carry the display state of an agent's informational question to the owner (a Codex `item/tool/requestUserInput` request or a `tt ask` call). It SHALL have states `pending`, `sending`, `answered`, `superseded`, `delivery_failed`; `answered` and `superseded` are terminal. The attention item of kind `question` remains the needs-you and dedupe carrier; the `question` entity is its display state.

#### Scenario: Allowed question transitions and reasons
- **WHEN** the question table is listed
- **THEN** `pending` → `sending`, `superseded`; `sending` → `answered`, `delivery_failed`, `superseded`; `delivery_failed` → `sending`; reasons are `superseded`: `task_ended`, `cleared`, `delivery_failed`: `agent_disconnected`; notify is `always` for `pending` and `delivery_failed` and `never` otherwise

#### Scenario: Asker withdraws the question
- **WHEN** Codex clears a pending `requestUserInput` request (turn ended or interrupted) before the owner's answer is marked `in_flight`
- **THEN** the question moves to `superseded` with reason `cleared` and no answer is sent

#### Scenario: tt ask timeout keeps the question
- **WHEN** a `tt ask` call reaches its timeout before the owner answers
- **THEN** the call gets error `timeout`, the question stays `pending`, and a later answer is stored for the next identical `tt ask` of the same attempt (capability `decision-relay`)

#### Scenario: Question resend
- **WHEN** the owner sends `question.resend` for a question in `delivery_failed`
- **THEN** the allowed move is `delivery_failed → sending`; for a question in any other state the result is `invalid_transition`

### Requirement: Agent instance states
Entity `agent` (G-5) SHALL have states `ready`, `not_installed`, `not_logged_in`, `untested`, each allowed to move to each of the other three, with no reasons and no notification. `degraded` SHALL NOT exist.

#### Scenario: Readiness changes on re-detection
- **WHEN** an instance in `untested` is re-detected with a pinned CLI version, or the owner opts in to the detected version
- **THEN** the transition `untested → ready` is allowed

#### Scenario: No degraded state
- **WHEN** a row with `agent.degraded` is decoded
- **THEN** decoding fails with `malformed_frame`

### Requirement: Entities carried unchanged from the registry
Entities `step`, `credential`, `core`, `bot`, `conversation`, `job`, `source` and `file` SHALL keep exactly the states, transitions and reasons of `status.json` as of 2026-12-10, except that `job.late` gains reason `core_down` (G-4) and `core.disconnected` gains reason `version_mismatch` (G-17).

#### Scenario: Slice 1 entities used as registered
- **WHEN** the tables for `step`, `credential` and `core` are listed
- **THEN** `step`: `running` → `done`, `failed`; `failed` → `running`, `fixed`; `credential`: `not_set` → `checking`; `checking` → `valid`, `invalid`, `keychain_denied`; `valid` → `checking`, `invalid`; `invalid` → `checking`; `keychain_denied` → `checking`; `core`: `connected` → `reconnecting`; `reconnecting` → `connected`, `disconnected`; `disconnected` → `reconnecting`, `connected`

#### Scenario: Version mismatch banner
- **WHEN** the shell's client receives `protocol_mismatch`
- **THEN** the shell sets `core.disconnected` with reason `version_mismatch`; `core.disconnected` without a reason means the core is not running

#### Scenario: Job late reasons
- **WHEN** the reasons of `job.late` are listed
- **THEN** they are exactly `asleep` and `core_down`

### Requirement: Risk tiers and owner offers
Risk ids SHALL be `scope` (tier 1), `external` (tier 2), `irreversible`, `credential`, `trust_config` (tier 3; `trust_config` is G-3). The owner decisions SHALL be `allow_once`, `allow_for_task`, `deny`; an approval whose highest tier is 3 SHALL offer only `allow_once` and `deny` (INV-AUTHZ-001).

#### Scenario: Tier 3 offers
- **WHEN** an approval row with risks `[external, credential]` is built
- **THEN** its tier is 3 and its `offers` are exactly `[allow_once, deny]`

#### Scenario: Tier 3 answer with allow_for_task
- **WHEN** `attention.answer` carries `allow_for_task` for a tier 3 approval
- **THEN** the result is error `not_permitted` and no state changes

### Requirement: Transition guard
The protocol SHALL provide one guard that accepts a state change only if `(entity, from, to)` is listed, and otherwise returns error `invalid_transition` naming entity, id, current state and attempted state. A change to the same state SHALL be rejected. Reducers in owning capabilities SHALL apply state changes only through it (INV-PROTOCOL-003).

#### Scenario: Listed change accepted
- **WHEN** the guard is asked for `task: verifying → running`
- **THEN** it accepts

#### Scenario: Unlisted change rejected
- **WHEN** the guard is asked for `task: running → done`
- **THEN** it returns `invalid_transition` with `{entity: "task", from: "running", to: "done"}` and nothing is applied

#### Scenario: Exhaustive enumeration
- **WHEN** every ordered pair of states of every entity is passed to the guard
- **THEN** exactly the listed pairs are accepted and every other pair, including every terminal-state exit and every self-transition, is rejected

### Requirement: Projection fields
Every row of an entity in the state table SHALL carry `state`, `since` (when that state was entered), optional `reason`, `asOf` (when the row was read) and `version` (CAS counter, increments on every change). `reason` SHALL be absent or one of the reasons registered for that state (INV-PROTOCOL-002).

#### Scenario: Missing projection field
- **WHEN** a task row without `since` is decoded
- **THEN** decoding fails with `malformed_frame`

#### Scenario: Unregistered reason
- **WHEN** an approval row has state `superseded` and reason `timeout`
- **THEN** decoding fails with `malformed_frame`

### Requirement: Notification semantics per state
Each state SHALL declare `notify` as `never`, `always`, or conditional. Conditional states are exactly `task.blocked` (only reasons `owner_input`, `merge_conflict`, `remote_diverged`) and `task.awaiting_merge` (predicate `ci_green`, or reason `ci_failed`). Conditions are named by registered predicate ids; Slice 1 has one: `ci_green`. The core SHALL raise notification candidates only for states that allow it (INV-NOTIFY-003, owned by `attention`).

#### Scenario: Blocked on a dependency does not notify
- **WHEN** a task enters `blocked` with reason `dependency`
- **THEN** the protocol's notify rule for that (state, reason) evaluates to false

#### Scenario: Awaiting merge notifies on CI outcome only
- **WHEN** a task is `awaiting_merge` with CI pending and no reason
- **THEN** the notify rule evaluates to false; with CI green, or with reason `ci_failed`, it evaluates to true

#### Scenario: Notify-always states in Slice 1
- **WHEN** the notify-always states of `task`, `approval`, `credential` are listed
- **THEN** they are exactly `task.waiting_approval`, `task.awaiting_review`, `task.done`, `task.failed`, `task.outcome_unknown`, `approval.pending`, `approval.delivery_failed`, `credential.invalid`; with G-18 approved, also `question.pending` and `question.delivery_failed`

### Requirement: Registry parity check
`status:check` and a protocol test SHALL both fail unless `status.json` and the protocol table have equal sets of: entity ids; entity owners; `entity.state` keys; `entity.from->to` transition keys; `entity.state.reason` keys; notify projection (`notify: true` iff protocol notify is not `never`; `notifyWhen` present iff conditional); risk ids with their tiers (INV-PROTOCOL-001). Each difference SHALL be reported as one line naming the key and which side lacks it.

#### Scenario: Equal key sets
- **WHEN** `status:check` runs on registry and table that match
- **THEN** it exits 0 and reports the counts of entities, states, transitions, reasons and risks compared

#### Scenario: State only in status.json
- **WHEN** `status.json` gains `task.paused` and the protocol table does not
- **THEN** `status:check` exits non-zero with the line `parity: task.paused missing in protocol` and the protocol parity test fails with the same problem

#### Scenario: Transition only in the protocol table
- **WHEN** the protocol table lists `task.verifying->running` and `status.json` does not
- **THEN** both checks fail naming `task.verifying->running missing in status.json`

#### Scenario: Notify mismatch
- **WHEN** `status.json` sets `task.awaiting_merge.notify` to true without `notifyWhen` while the protocol rule is conditional
- **THEN** both checks fail naming `task.awaiting_merge notifyWhen`

#### Scenario: Visual fields are not compared
- **WHEN** only a label, glyph, kind, placement, `after` or `showAfterMs` changes in `status.json`
- **THEN** the parity check passes

#### Scenario: Design-only edit is caught by the fast gate
- **WHEN** a change touches only `design/system/status.json`
- **THEN** `bun run check:fast` runs `status:check`, which runs the parity check

### Requirement: Registry gap additions
`status.json` SHALL gain exactly the keys needed for parity with the protocol table, with copy for every added reason. Nothing SHALL be removed; G-7 and G-12 add nothing.

#### Scenario: Added keys
- **WHEN** the keys added to `status.json` are listed
- **THEN** they are task states `finalizing` (收尾中, `active`) and `awaiting_merge` (待合并, `needs_owner`), entity `agent`, risk `trust_config` (tier 3), entity `question` (G-18), the G-13 and G-14 transitions, and reasons `task.outcome_unknown.setup_unconfirmed` (G-14), `task.awaiting_merge.ci_failed` (G-15), `task.blocked.remote_diverged` (G-16), `core.disconnected.version_mismatch` (G-17) plus the G-2, G-4, G-6, G-9, G-10, G-11 and G-18 reasons

#### Scenario: Added reason copy
- **WHEN** `status:check` validates the registry after the additions
- **THEN** each of `task.blocked.merge_conflict`, `task.blocked.remote_diverged`, `core.disconnected.version_mismatch`, `task.failed.agent_start`, `task.failed.pr_closed`, `task.failed.timeout`, `task.outcome_unknown.lane_host_lost`, `task.outcome_unknown.verify_unclear`, `task.outcome_unknown.archive_unconfirmed`, `task.outcome_unknown.setup_unconfirmed`, `task.awaiting_merge.ci_failed`, `question.superseded.task_ended`, `question.superseded.cleared`, `question.delivery_failed.agent_disconnected`, `approval.superseded.cleared`, `job.late.core_down` has non-empty copy

#### Scenario: Nothing removed
- **WHEN** the key sets of `status.json` before and after the change are compared
- **THEN** the before set is a subset of the after set

#### Scenario: No attention entity
- **WHEN** the entity list of `status.json` is read after the change
- **THEN** it has no `attention` entity and no state for "needs owner review" (G-7, G-12)

### Requirement: Attempt control version
Each attempt SHALL carry `controlVersion` (integer ≥ 1), distinct from the task row `version`. It SHALL increase exactly when the task enters `cancelled`, `queued` (retry), `verifying`, `finalizing`, `outcome_unknown`, `done` or `failed`.

#### Scenario: Resolving one approval keeps another answer valid
- **WHEN** the task moves `waiting_approval → running` after one approval resolves while the owner's answer to a second approval of the same attempt is queued
- **THEN** `controlVersion` is unchanged and the queued answer's preconditions still hold

#### Scenario: Cancel invalidates queued sends
- **WHEN** the owner cancels the task
- **THEN** `controlVersion` increases and every queued send recorded against the old value fails the send gate

### Requirement: Send-gate precondition shape
Send-gate preconditions SHALL be `{controlVersion, attemptGeneration, mandateVersion, approvalState?, questionState?, requestKey?}`: `approvalState` and `requestKey` for approval answers, `questionState` (and `requestKey` when the question came from an agent request) for question answers. The task row `version` SHALL NOT be a send-gate precondition.

#### Scenario: Approval answer preconditions
- **WHEN** capability `decision-relay` records the outbox effect for an owner's answer to approval A
- **THEN** its preconditions are `{controlVersion, attemptGeneration, mandateVersion, approvalState: "sending", requestKey}` and contain no task row `version`

#### Scenario: Question answer preconditions
- **WHEN** an owner's answer to a `tt ask` question is recorded
- **THEN** its preconditions are `{controlVersion, attemptGeneration, mandateVersion, questionState: "sending"}`

### Requirement: Identifiers
Entity ids SHALL be `<prefix>_<ULID>` (26 Crockford base32 characters, uppercase) with prefixes `task`, `attempt`, `lane`, `approval`, `attention`, `cmd`, `effect`, `cred`, `agent`, `mandate`, `grant`, `evidence`, `artifact`, `step`, `repo`, `template`, `call`, `boot`, `sub`, `question`. Ids are opaque; a decoder SHALL reject a wrong prefix for the field.

#### Scenario: Wrong prefix
- **WHEN** `task.cancel` arrives with `taskId: "lane_01JF3Q5Z8X9T2W4V6R7S8M0N1P"`
- **THEN** the result is error `invalid_args` naming field `taskId`

#### Scenario: Request key
- **WHEN** an agent request with JSON-RPC id `41` arrives on lane `lane_01JF…` at connection epoch 1
- **THEN** its `requestKey` is `lane_01JF…/1/n41`; a string JSON-RPC id `"a/b"` gives `lane_01JF…/1/sYS9i` (base64url of the UTF-8 bytes); two requests with different JSON-RPC ids never share a key (INV-APPROVAL-001)

### Requirement: Scalars, times and keys
Counters (`generation` ≥ 1, `version` ≥ 0, `seq` ≥ 1, `connEpoch` ≥ 1, `claimEpoch` ≥ 1, journal `offset` ≥ 0) SHALL be JSON safe integers. Timestamps SHALL be RFC 3339 UTC with milliseconds (`2026-12-10T09:04:00.000Z`); durations are integer milliseconds. Attention dedupe keys and notification keys SHALL use the formats defined by the protocol.

#### Scenario: Unsafe integer
- **WHEN** a `changed` frame carries `seq: 9007199254740993`
- **THEN** decoding fails with `malformed_frame`

#### Scenario: Dedupe key formats
- **WHEN** dedupe keys are built
- **THEN** they are `approval:<requestKey>`, `question:<attemptId>:<sha256 hex of the normalized question>`, `review:<taskId>:<candidateSha>`, `merge:<taskId>:<prNumber>`, `unknown:<taskId>:<generation>:<reason>`, `credential:<credentialId>`, notification keys are `notify:<entity>:<id>:<state>:<since>`, and pull-request observation keys are `pr:<taskId>:<prNumber>:<state>:<ciState>:<mergeSha or ->` with `ciState` one of `none`, `pending`, `green`, `red`

### Requirement: Framing
All three channels SHALL use newline-delimited JSON over a Unix stream socket: one UTF-8 JSON object per line, no raw newline inside a frame, every frame with a string `type`. Maximum frame sizes: owner channel 1 MiB, `tt` channel 256 KiB, lane-host channel 16 MiB.

#### Scenario: Oversized frame
- **WHEN** a peer sends an owner-channel frame of 1 MiB + 1 byte
- **THEN** the receiver sends a fatal `error` with code `frame_too_large` and closes the connection without parsing the frame

#### Scenario: Malformed frame
- **WHEN** a line is not valid JSON, is not an object, or fails its schema
- **THEN** the receiver sends a fatal `error` with code `malformed_frame` and closes the connection; no part of the frame is applied (INV-PROTOCOL-005)

### Requirement: Owner channel handshake
The first client frame SHALL be `hello{client: {kind, version}, mode, protocolVersion, token}` with `kind` one of `shell`, `notifier`, `devtool`, `e2e` and `mode` `full` or `notify-only`; the core answers `welcome{coreVersion, protocolVersion, bootId, serverTime}` or a fatal error. When the client is the WebView, `token` SHALL be `null` in the frame it sends and the shell's Rust host SHALL set it before forwarding; no core → client frame carries the token.

#### Scenario: Frame before hello
- **WHEN** a client's first frame is `subscribe`
- **THEN** the core sends a fatal `error` with code `hello_required` and closes

#### Scenario: Bad token
- **WHEN** `hello` carries a token that does not match the owner token
- **THEN** the core sends a fatal `error` with code `unauthorized`, whose message does not say which check failed, and closes

#### Scenario: Notify-only connection
- **WHEN** a client connects with `mode: notify-only` (reserved for the closed-shell fallback path (b); the chosen notifier helper does not connect)
- **THEN** it may subscribe only to topic `attention` and every `command` it sends returns `not_permitted`

#### Scenario: Presence frame
- **WHEN** a `shell` client in `full` mode sends `presence{focused, visible: [{entity, id}]}` after `welcome`
- **THEN** the core records it as that connection's latest presence (used by capability `attention` for notification suppression), sends no `result`, and writes no audit row; a `presence` frame from any other client kind returns non-fatal `not_permitted`

#### Scenario: Bridged hello
- **WHEN** the WebView library connects through the Rust host
- **THEN** the frame the WebView sends has `token: null` and the frame the core receives has the owner token

### Requirement: Protocol version compatibility
`protocolVersion` SHALL be `{major, minor}`, starting at `{1, 0}`. A different major SHALL end the connection with fatal error `protocol_mismatch` carrying both versions and no partial service (INV-PROTOCOL-004, owned by `core-transport`). Within one major, receivers SHALL ignore unknown optional fields; an unknown message type SHALL get a non-fatal `unknown_message_type` error.

#### Scenario: Major mismatch
- **WHEN** a client with major 2 sends `hello` to a core with major 1
- **THEN** the core replies fatal `protocol_mismatch` with `{core: {major: 1, minor: 0}, client: {major: 2, …}}` and processes no other frame

#### Scenario: Newer minor field
- **WHEN** a client at `{1, 0}` receives a task row with an extra field `foo`
- **THEN** the row is applied and `foo` is ignored

### Requirement: Subscriptions and snapshots
`subscribe{subscriptionId, topics}` SHALL be answered by a snapshot of every row in those topics, then live changes. Slice 1 topics are `tasks`, `approvals`, `questions`, `attention`, `agents`, `credentials`, `settings`, `repos`, `templates`, `steps:<taskId>`, `evidence:<taskId>`. A snapshot MAY be split into chunks; it carries `asOf` and `seq` (the audit sequence it reflects).

#### Scenario: Chunked snapshot
- **WHEN** a snapshot is sent in three chunks
- **THEN** each chunk carries `{subscriptionId, asOf, seq, chunk: {index, last}}`, only the third has `last: true`, and the client applies the rows only after the last chunk

#### Scenario: Unknown topic
- **WHEN** `subscribe` names topic `jobs` in Slice 1
- **THEN** the core sends a non-fatal `error` with code `invalid_args` and `ref.subscriptionId`, and no snapshot

#### Scenario: Needs-you count in the attention topic
- **WHEN** a client subscribes to `attention`
- **THEN** the snapshot contains every open attention item and exactly one `counter` row with id `needs_you` whose value equals the number of open items (INV-ATTN-001, owned by `attention`)

### Requirement: Change stream
After a snapshot, the core SHALL send `changed{subscriptionId, seq, entity, id, row, op, rowVersion}` in non-decreasing `seq` order per connection; several frames MAY share a `seq` (one transaction). `row: null` means the row left the topic. Gaps in `seq` are normal. Reconnecting SHALL yield a fresh snapshot, never a replay (INV-TRANSPORT-002, owned by `core-transport`).

#### Scenario: Duplicate change
- **WHEN** the client receives `changed` with `seq` less than the last applied `seq` of that subscription, or with `seq` equal to the applied snapshot's `seq`, or a second time with the same change identity
- **THEN** it drops the frame

#### Scenario: Seq gap
- **WHEN** the client receives `seq` 41 after 37
- **THEN** it applies the change and does not request a replay

### Requirement: Commands, results and receipts
`command{commandId, name, args}` SHALL be answered by exactly one `result{commandId, ok, receipt, value?}` or `result{commandId, ok: false, error}`. The receipt is `{commandId, seq, at, duplicate}`. A repeated `commandId` with the same name and args SHALL return the original result, `seq` and `at` with `duplicate: true` (INV-STORE-001); with a different name or args it SHALL return `conflict`.

#### Scenario: Resend after reconnect
- **WHEN** the client resends `command` with the `commandId` of a command already committed
- **THEN** the result equals the original result, including `receipt.seq` and `receipt.at`, except `receipt.duplicate: true`, and no state changes again

#### Scenario: Reused command id
- **WHEN** a client sends `commandId` `cmd_A` for `task.cancel` and later `cmd_A` for `task.retry`
- **THEN** the second result is error `conflict` and nothing is applied

### Requirement: Slice 1 owner command catalogue
The owner channel SHALL accept exactly the 25 Slice 1 command names listed below, each with the argument schema the protocol defines; every other name is `unknown_command`.

#### Scenario: Command names
- **WHEN** the Slice 1 command catalogue is listed
- **THEN** it is exactly `task.dispatch`, `task.cancel`, `task.retry`, `task.sendBack`, `task.accept`, `task.discard`, `task.resolveUnknown`, `task.openLane`, `task.openPr`, `task.refreshMerge`, `attention.answer`, `approval.resend`, `question.resend`, `agent.configure`, `agent.recheck`, `agent.optIn`, `credential.set`, `credential.check`, `credential.remove`, `settings.update`, `repo.add`, `repo.remove`, `repo.confirmChecks`, `template.save`, `template.remove`

#### Scenario: Unknown command
- **WHEN** a client sends `command` with name `task.merge`
- **THEN** the result is error `unknown_command`; talktalk has no merge command (OD4)

#### Scenario: Acceptance binds the candidate
- **WHEN** `task.accept{taskId, candidateSha, confirmedItemIds}` arrives and `candidateSha` differs from the task's current candidate, or `confirmedItemIds` does not cover every checklist item of the current evidence
- **THEN** the result is error `precondition_failed` (`stale_candidate` or `checklist_incomplete`) with the expected values in `details`, and the task stays `awaiting_review`

#### Scenario: Dispatch gate refusal
- **WHEN** `task.dispatch` is refused by the dispatch gate
- **THEN** the result is error `gate_refused` with `details.reason` one of `change_invalid`, `change_uncommitted`, `instance_not_ready`, `active_lane_exists`, `template_missing`, `credential_unavailable`

#### Scenario: Answer kinds
- **WHEN** `attention.answer` is decoded
- **THEN** `answer` is exactly one of `{decision: allow_once | allow_for_task | deny, note?}`, `{optionId}` or `{text}`; an answer to an item that is no longer `open` or whose origin is no longer current returns `stale_origin` (INV-APPROVAL-002, owned by `decision-relay`)

### Requirement: Row schemas
Rows SHALL be discriminated by `entity` and carry `{entity, id, version, asOf}`. Slice 1 row entities are `task`, `approval`, `question`, `attention`, `counter`, `agent`, `credential`, `step`, `evidence`, `settings`, `repo`, `template`. Every approval, question and attention row SHALL carry its origin (`taskId`, `attemptId`, `generation`, and `requestKey` for agent requests).

#### Scenario: Origin on every owner-facing item
- **WHEN** an approval row, a question row, or an attention row of kind `approval` or `question` is decoded without `attemptId`, `generation` or (for approvals, and for questions with `source: agent_request`) `requestKey`
- **THEN** decoding fails with `malformed_frame`

#### Scenario: Notification permission in the settings row
- **WHEN** the `settings` row is decoded
- **THEN** it carries read-only `notificationPermission` ∈ {`unknown`, `authorized`, `provisional`, `denied`, `not_determined`}, set only by the core from the notifier helper's result (capability `closed-shell-notifications`); `settings.update` carrying `notificationPermission` returns `invalid_args`

#### Scenario: Attention item states
- **WHEN** an attention row is decoded
- **THEN** its `kind` is one of `approval`, `question`, `review`, `merge`, `unknown_outcome`, `blocked`, `credential`, `source` and its `state` is one of `open`, `answered`, `superseded`

### Requirement: Secret-typed fields
A field typed secret SHALL appear only in `credential.set.args.value` (client → core; the single secret value in INV-CRED-001's wire rule, owner to confirm), `hello.token` (the owner token, client → core) and `lane.hello.laneToken`. No core → client frame, result, row, error, `tt` frame or audit record SHALL contain a secret-typed field, and frame logging SHALL replace every secret-typed value with `[redacted]` (INV-PROTOCOL-006; supports INV-CRED-001).

#### Scenario: Allowlist enforced on the schema set
- **WHEN** the protocol's schema set is scanned for secret-typed fields
- **THEN** exactly the three allowlisted fields are found

#### Scenario: Credential receipt carries the ref only
- **WHEN** `credential.set` succeeds
- **THEN** its result value is `{credentialId}` and contains no part of the stored value

#### Scenario: Logged frame
- **WHEN** a `credential.set` frame is passed to the protocol's frame logger
- **THEN** the logged text contains `[redacted]` in place of the value

#### Scenario: Logged hello
- **WHEN** a `hello` frame carrying the owner token (set by the shell's Rust host, or by a token-auth client) is passed to the protocol's frame logger (lead amendment 2026-12-10, AGENTS.md N2)
- **THEN** the logged text contains `[redacted]` in place of the token and no part of the token; a `hello` with `token: null` is logged with `null`

### Requirement: tt channel
The `tt` CLI SHALL send one `tt.call{protocolVersion, callId, taskId, attemptId, generation, op, args}` per connection to its lane's `tt.sock` and receive one `tt.reply{callId, ok, value | error}`. Allowed ops are `report` (`progress`, `blocked`, `ready`), `ask` and `artifact.add`; every other op, including every owner command name, SHALL return `not_permitted` (INV-SEC-001).

#### Scenario: Owner command over tt
- **WHEN** a process in a lane sends `tt.call` with op `task.accept`
- **THEN** the reply is error `not_permitted` and nothing reaches the core's command handlers

#### Scenario: Stale generation
- **WHEN** `tt.call` carries a generation older than the attempt's current generation, or an attempt id of another attempt
- **THEN** the reply is error `stale_generation` and the call is audited, never applied (INV-DISPATCH-002, owned by `dispatch`)

#### Scenario: Ask reply
- **WHEN** `tt ask` is answered by the owner before its timeout
- **THEN** the reply value is `{answer: {optionId} | {text}}`; if the timeout passes first the reply is error `timeout`

#### Scenario: Artifact path outside the worktree
- **WHEN** `artifact.add` carries an absolute path or a path containing `..`
- **THEN** the reply is error `invalid_args`

### Requirement: Lane-host channel
The lane host SHALL open the channel with `lane.hello{laneId, laneToken, protocolVersion, hostPid, agentPid, connEpoch, journalHead}` and forward agent output as `lane.journal{offset, connEpoch, at, line}`, `tt` calls as `lane.tt`, write outcomes as `lane.writeResult` and exits as `lane.exited`. The core sends `lane.welcome{ackedOffset}`, `lane.ack`, `lane.write{outboxId, claimEpoch, line}`, `lane.ttReply`, `lane.closeTt` and `lane.stop`.

#### Scenario: Catch-up after core restart
- **WHEN** the core welcomes a reconnecting lane host with `ackedOffset: 120` and the journal head is 130
- **THEN** the lane host sends `lane.journal` frames with offsets 121 through 130 in order, and the core applies each `(laneId, offset)` at most once (INV-DISPATCH-007, owned by `lane-host`)

#### Scenario: Stale write epoch
- **WHEN** the lane host receives `lane.write` for an outbox id with a `claimEpoch` lower than one it already saw for that outbox id
- **THEN** it writes nothing to the agent and answers `lane.writeResult{written: false, error: {code: "stale_epoch"}}` (supports INV-OUTBOX-003)

### Requirement: Error model
Every error SHALL be `{code, message, retryable, details?}` with `code` from the protocol's error registry (23 codes, listed below). A more specific cause SHALL go in `details.reason`, using only the slugs the protocol registers for that code. `message` is diagnostic text; the shell maps codes to copy.

#### Scenario: Error codes
- **WHEN** the error registry is listed
- **THEN** it is exactly `hello_required`, `unauthorized`, `protocol_mismatch`, `frame_too_large`, `malformed_frame`, `unknown_message_type`, `unavailable`, `unknown_command`, `invalid_args`, `not_found`, `invalid_transition`, `precondition_failed`, `stale_origin`, `gate_refused`, `not_permitted`, `conflict`, `read_only`, `internal`, `stale_generation`, `lane_mismatch`, `stale_epoch`, `timeout`, `lane_closed`

#### Scenario: Retryability is fixed per code
- **WHEN** an error is built
- **THEN** `retryable` is true exactly for `unavailable`, `read_only` and `timeout`, and false for every other code

#### Scenario: Registered detail reasons
- **WHEN** an error carries `details.reason`
- **THEN** it is one of the slugs registered for its code: `gate_refused`: `change_invalid`, `change_uncommitted`, `instance_not_ready`, `active_lane_exists`, `template_missing`, `credential_unavailable`; `invalid_transition`: `not_cancellable`, `done_requires_merge`; `precondition_failed`: `stale_candidate`, `checklist_incomplete`, `not_terminal`, `session_ended`, `repo_busy`; `invalid_args`: `path_outside_worktree`, `kind_not_available`

#### Scenario: Unknown error code from a newer peer
- **WHEN** the client library decodes an error whose code is not in its registry
- **THEN** it surfaces the error as code `internal` with the original code in `details.originalCode`

#### Scenario: No secrets in messages
- **WHEN** an error is built from a failure whose text contains a value of a secret-typed field
- **THEN** the error `message` and `details` contain `[redacted]` instead

### Requirement: Client transport library
The protocol SHALL ship a platform-free client (no Bun, Node or Tauri imports; injected clock, scheduler and id source) that runs over any frame port, exposes connection state `connected | reconnecting | disconnected` as the `core` entity, resubscribes with a fresh snapshot after every reconnect, and marks data stale while not connected.

#### Scenario: Connection loss
- **WHEN** the frame port closes while connected
- **THEN** the client state moves `connected → reconnecting` at once and reconnect attempts follow the protocol backoff (250 ms doubling to a 5 s cap) on the injected scheduler

#### Scenario: Core not running
- **WHEN** a reconnect attempt fails because no listener exists, or three consecutive attempts fail
- **THEN** the state moves to `disconnected` and attempts continue at the cap interval

#### Scenario: Version mismatch stops reconnecting
- **WHEN** the core answers `protocol_mismatch`
- **THEN** the state moves to `disconnected` with reason `version_mismatch` and the client makes no further automatic attempts

#### Scenario: Reconnect replaces state
- **WHEN** the client reconnects
- **THEN** it sends `hello`, re-sends `subscribe` for every active subscription, and replaces each subscription's rows with the new snapshot, dropping rows absent from it

#### Scenario: Command resent with the same id
- **WHEN** a command was sent and the connection dropped before its result
- **THEN** after reconnect the client resends it with the same `commandId`, and a single `send()` call never produces two different command ids (INV-PROTOCOL-007)

#### Scenario: Malformed inbound frame
- **WHEN** an inbound frame fails decoding
- **THEN** the client closes the port and reconnects, so state comes from a fresh snapshot (INV-PROTOCOL-005)

#### Scenario: Heartbeat
- **WHEN** no `pong` arrives within 3 s of a `ping` sent after 10 s of silence
- **THEN** the client treats the connection as lost

#### Scenario: No polling
- **WHEN** a connected client with active subscriptions runs for 100 scheduler ticks of 10 s each with no owner action
- **THEN** the only frames it sends are `ping`

### Requirement: Invariant registry entries
Each registry entry SHALL be `{id, statement, layer, owner, slice}` with `layer` in `unit | property | integration | contract | e2e`, `owner` an OpenSpec change id and `slice` 1–4. The registry SHALL be seeded with the 19 core invariants of overview §10.1, the Slice 1 entries of §10.2, the new ids defined by Slice 1 change specs, and INV-PROTOCOL-001…003, 005…007 (owner `protocol-states-and-wire`).

#### Scenario: Core seed present
- **WHEN** the registry is read after this change
- **THEN** it contains INV-STORE-001, INV-OUTBOX-002, INV-OUTBOX-003, INV-OUTBOX-004, INV-DISPATCH-001, INV-DISPATCH-002, INV-DISPATCH-003, INV-DISPATCH-005, INV-DISPATCH-006, INV-DISPATCH-007, INV-APPROVAL-001, INV-APPROVAL-002, INV-AUTHZ-001, INV-AUTHZ-002, INV-AUTHZ-003, INV-SEC-001, INV-VERIFY-001, INV-FINAL-001, INV-CRED-001, each with the owner change of overview §10.1

#### Scenario: Slice 1 owned seed present
- **WHEN** the registry is read after this change
- **THEN** it also contains INV-OUTBOX-001, INV-STORE-005, INV-STORE-006, INV-STORE-007 (`core-store-outbox`), INV-CRED-002, INV-CRED-003 (`credentials-keychain`), INV-TRANSPORT-001, INV-TRANSPORT-002, INV-PROTOCOL-004 (`core-transport`), INV-DISPATCH-009 (`lane-host-sandbox`), INV-ADAPTER-001…004 (`adapter-codex`), INV-AUTHZ-004, INV-AUTHZ-007, INV-AUTHZ-008 (`authz-mandates`), INV-ATTN-001, INV-ATTN-002, INV-NOTIFY-001…003 (`attention-notifications`), INV-DISPATCH-004, INV-DISPATCH-008 (`u1-dispatch-lanes`), INV-APPROVAL-003, INV-APPROVAL-004 (`u2-decision-relay`)

#### Scenario: Ids defined by other Slice 1 changes present
- **WHEN** the registry is read after this change
- **THEN** it also contains INV-STORE-008…011, INV-OUTBOX-005…007 (`core-store-outbox`); INV-CONTRACT-001, -002, INV-FAKEAGENT-001, -002 (`agent-adapter-contract`); INV-CRED-004 (`credentials-keychain`); INV-SHELL-001…005 (`shell-foundation`); INV-TRANSPORT-003 (`core-transport`); INV-DAEMON-001…005 (`core-daemon-lifecycle`); INV-LANE-001…004 (`lane-host-sandbox`); INV-ADAPTER-005 (`adapter-codex`); INV-AUTHZ-009…011 (`authz-mandates`); INV-ATTN-003, -004, INV-NOTIFY-004…006 (`attention-notifications`); INV-SURFACE-001…006 (`shell-lanes-approvals`); INV-DISPATCH-010…014 (`u1-dispatch-lanes`); INV-CLOSED-001…003 (`notify-when-shell-closed`); INV-VERIFY-002…004, INV-FINAL-002…004 (`u1-verify-finalize`); INV-APPROVAL-005, -006 (`u2-decision-relay`); INV-SLICE1-001…005 (`slice1-closed-loop-e2e`)

#### Scenario: Multi-segment area rejected
- **WHEN** an id such as `INV-AGENT-CONTRACT-001` is registered or named by a test
- **THEN** the meta-test fails with `malformed-id`; the registry uses `INV-CONTRACT-001` instead

### Requirement: Invariant meta-test rule
The meta-test SHALL fail on a malformed or duplicate id, a missing or invalid field, an id a test names but the registry lacks, an `owner` that is neither an active change (`openspec/changes/<owner>/`) nor archived (`openspec/changes/archive/<date>-<owner>/`), and an untested entry whose owner is archived. An untested entry whose owner is active SHALL be reported as pending.

#### Scenario: Pending entry
- **WHEN** INV-OUTBOX-003 has no test and `openspec/changes/core-store-outbox/` exists unarchived
- **THEN** the meta-test passes and prints `pending: INV-OUTBOX-003 (core-store-outbox)`

#### Scenario: Archived owner without a test
- **WHEN** `core-store-outbox` is archived and no test names INV-OUTBOX-003
- **THEN** the meta-test fails with `untested: INV-OUTBOX-003`

#### Scenario: Unknown owner
- **WHEN** an entry names owner `no-such-change`
- **THEN** the meta-test fails with `unknown-owner: <id> (no-such-change)`

#### Scenario: Strict slice mode
- **WHEN** the meta-test runs with `TT_INVARIANTS_REQUIRE_SLICE=1`
- **THEN** every entry with `slice` ≤ 1 must be tested, pending or not

#### Scenario: C0's own invariants are tested in C0
- **WHEN** this change is archived
- **THEN** INV-PROTOCOL-001, -002, -003, -005, -006 and -007 are each named by at least one test under `packages/protocol/test/`

### Requirement: Protocol change control
After this change, a new entity, state, transition, reason, message, field, command, topic, error code or registry entry SHALL land only through an OpenSpec change to capability `protocol`, reviewed by the lead. Adding optional fields, messages, commands or topics bumps `minor`; removing or changing the meaning of any name bumps `major`.

#### Scenario: Removal is a major bump
- **WHEN** a follow-up removes a reason code
- **THEN** its protocol version raises `major` and the parity check requires the same removal in `status.json`

### Requirement: Protocol decisions are deterministic rejections
The protocol SHALL make no owner-facing or automatic business decision. Its only automatic decisions are deterministic rejections (decode failure, unlisted transition, version mismatch, op not allowed, secret field misplaced); each yields a typed error and changes nothing. Questions the protocol cannot answer belong to the owning capability, and from there to the owner.

#### Scenario: No fallback guessing
- **WHEN** a value cannot be decoded or a transition is not listed
- **THEN** the protocol returns a typed error; it never substitutes a default state, reason or command

### Requirement: Critical errors
The following SHALL never happen, and the tests named per item SHALL catch them: a state, transition or reason used but not in the table (guard and decoder tests); `status.json` and the table disagreeing (INV-PROTOCOL-001); a secret value in any core → client frame, row, error, `tt` frame or log line (INV-PROTOCOL-006); a frame applied without decoding (INV-PROTOCOL-005); one owner intent sent under two command ids (INV-PROTOCOL-007).

#### Scenario: Each critical error has a failing test
- **WHEN** each item is introduced deliberately into a copy of the package (extra state, removed transition, secret field in a row schema, decoder bypass, new id on resend)
- **THEN** at least one protocol test fails for each

#### Scenario: tt reaching owner commands
- **WHEN** any owner command name is sent as a `tt` op
- **THEN** the reply is `not_permitted` in every case

### Requirement: Acceptance metrics
This capability SHALL meet, measured by its tests: parity problems = 0; guard decisions matching the table on 100% of ordered state pairs; 100% of message and row types with a round-trip fixture and one rejected fixture per required field; secret-typed fields outside the allowlist = 0; secret values in generated core → client frames = 0; frames other than `ping` sent by an idle connected client = 0 (baseline: 55 manual polls, 637 scheduled status checks, `statusPolls`).

#### Scenario: Metrics reported by the test run
- **WHEN** `bun test packages/protocol` runs
- **THEN** every metric above is asserted by a named test and the run fails if any metric is missed

### Requirement: Change identity
A `changed` frame SHALL carry `op` (`insert`, `update`, or `delete` iff `row` is null) and `rowVersion` (`row.version`, or the removed row's last version for a delete); both are optional in the schema (protocol 1.1) and the decoder SHALL reject a frame where they contradict `row`. The change identity is `(seq, entity, id, rowVersion, op)`; for a frame without them the client SHALL use `row.version` and `delete`/`update` from `row`.

#### Scenario: Contradicting op is rejected
- **WHEN** a `changed` frame has `op: "delete"` with a non-null `row`, or `rowVersion` different from `row.version`
- **THEN** decoding fails and the client reconnects with a fresh snapshot (INV-PROTOCOL-005)

#### Scenario: Frame from a 1.0 core
- **WHEN** a `changed` frame without `op` and `rowVersion` carries a row at version 3
- **THEN** its identity uses `rowVersion` 3 and `op` `update`, and it is applied by the same rule

### Requirement: Change deduplication by identity
The client SHALL drop a `changed` frame only when its `seq` is below the last applied `seq`, equals the applied snapshot's `seq`, or equals the last applied change's `seq` with an identity already applied at that `seq`; it SHALL apply every other frame. It SHALL keep identities for the current `seq` only (INV-PROTOCOL-008).

#### Scenario: Two rows changed in one transaction share a seq
- **GIVEN** a subscription whose snapshot has `seq` 40
- **WHEN** the client receives `changed{seq: 41, entity: "task", id: A, rowVersion: 2, op: "update"}` and then `changed{seq: 41, entity: "approval", id: B, rowVersion: 1, op: "insert"}`
- **THEN** both rows are applied, and a repeat of either frame is dropped

### Requirement: Receipt sequence
`receipt.seq` SHALL be the highest audit sequence at the command's commit and `receipt.at` its commit time, so that every `changed` frame caused by the command has `seq ≤ receipt.seq`.

#### Scenario: Receipt orders against the change stream
- **WHEN** a command's result carries `receipt.seq` 52
- **THEN** a subscription that has applied changes up to `seq` 52 shows every row the command changed
