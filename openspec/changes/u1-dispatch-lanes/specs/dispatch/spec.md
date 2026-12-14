# Spec Delta

## Purpose

Owns the lifecycle of engineering tasks dispatched to local coding agents: from the owner's
dispatch through an isolated, fenced lane to an exact, verified candidate, with every lost outcome
turned into an owner decision and no automatic retry (vision U1, P1, P2, P5).

Invariants owned (overview §10): INV-DISPATCH-001, -002, -003, -004, -005, -006, -008. Referenced:
INV-DISPATCH-007 and -009 and INV-SEC-001 (C7), INV-OUTBOX-002…005 (C1), INV-AUTHZ-003 (C9),
INV-CRED-001 (C3), INV-APPROVAL-002 (C13), INV-FINAL-001 (C12). New ids (registered by a C0
follow-up): INV-DISPATCH-010 every agent-bound send goes through the outbox on the attempt's serial
key with the attempt fence; INV-DISPATCH-011 a lane receives only the secrets its mandate lists,
only through the spawn environment, and verification receives none; INV-DISPATCH-012 creating a
candidate never moves a branch, never touches the agent's index or files, and pins the candidate
under a ref the lane cannot write; INV-DISPATCH-013 only a change that validates and is committed
unmodified at the recorded base commit is dispatched; INV-DISPATCH-014 exhausting a budget
interrupts the turn and fails the task, never continues.

Terms: **attempt fence** = (taskId, attemptId, generation, controlVersion), where `controlVersion`
is the protocol's attempt control version (capability `protocol`, design D18): it increases exactly
when the task enters `cancelled`, `queued` (retry or re-dispatch), `verifying`, `finalizing`,
`outcome_unknown`, `done` or `failed`, so running ⇄ waiting_approval and running ⇄
blocked(owner_input) never change it. Send-gate preconditions are the protocol's
`{controlVersion, attemptGeneration, mandateVersion, approvalState?, requestKey?}` (`questionState?`
for question answers). **Agent-bound send** = start session and first turn, fix turn, owner turn,
approval or question answer, interrupt.

## ADDED Requirements

### Requirement: Tasks and attempts
A `change` task SHALL have one or more attempts with generations 1, 2, … assigned in order; at most
one attempt SHALL be active, and at most one active lane SHALL exist per (repository, change id)
across all tasks (INV-DISPATCH-008).

#### Scenario: Second dispatch of the same change is refused
- **GIVEN** an active lane for change `x` in repository R
- **WHEN** the owner dispatches change `x` in R again
- **THEN** the command is refused (`gate_refused`, reason `active_lane_exists`) naming the existing task, and no task, attempt or effect is created

#### Scenario: Generations are strictly increasing
- **WHEN** a task has been retried twice by the owner
- **THEN** its attempts have generations 1, 2, 3, only generation 3 is active, and generations 1 and 2 are terminal

### Requirement: Transitions come only from the protocol table
Every task state change SHALL be one of the transitions listed for `task` in the protocol package,
with a reason from its registered reasons. A handler that would emit any other transition SHALL
fail the command instead.

#### Scenario: Generated command sequences never leave the table
- **WHEN** a property test applies at least 10,000 generated sequences of owner commands, adapter events, `tt` calls, effect results, timers and restarts
- **THEN** every emitted task transition and reason is listed in the protocol table

### Requirement: Dispatch gate
Before a task is created the core SHALL check, without side effects: the change validates with
`openspec validate <id> --strict` at the base commit; `openspec/changes/<id>/` has no uncommitted
edits in the base checkout; the chosen agent instance is `ready` (or `untested` with the owner's
opt-in); a repo template exists; every credential ref the template injects is `valid`; and no lane
for the change is active (INV-DISPATCH-013).

#### Scenario: Uncommitted change files are refused
- **GIVEN** `openspec/changes/x/tasks.md` has uncommitted edits in the repository checkout
- **WHEN** the owner dispatches change `x`
- **THEN** the dispatch is refused (`gate_refused`, reason `change_uncommitted`) and nothing is created

#### Scenario: Validation failure is refused with its output
- **WHEN** `openspec validate x --strict` fails at the base commit
- **THEN** the dispatch is refused (`gate_refused`, reason `change_invalid`), carrying the redacted validator output, and nothing is created

#### Scenario: Instance not ready
- **WHEN** the selected instance is `not_installed`, `not_logged_in`, or `untested` without owner opt-in
- **THEN** the dispatch is refused (`gate_refused`, reason `instance_not_ready`) with the instance state (`not_installed`, `not_logged_in`, `untested`) in `details` (DP-05: the owner chooses another instance or opts in)

#### Scenario: Missing template or credential
- **WHEN** the repository has no template for `change` tasks, or a template credential is not `valid`
- **THEN** the dispatch is refused (`gate_refused`, reason `template_missing` or `credential_unavailable`) naming the template or credential ref, never its value

#### Scenario: Tasks without commands are dispatched
- **GIVEN** a valid, committed change whose tasks have no executable verification commands
- **WHEN** the owner dispatches it
- **THEN** the gate passes (acceptance of those tasks is handled by verification as "needs owner review", overview §2.8.2)

### Requirement: Task, attempt and mandate in one transaction
A passing dispatch SHALL create, in one transaction, the task in `queued`, attempt generation 1 with
its recorded base commit and target branch, the mandate instantiated by the authorization capability
from the owner's template, and the worktree-creation effect (INV-AUTHZ-003). No effect for the task
SHALL run without that mandate.

#### Scenario: Fault during the dispatch transaction
- **WHEN** a fault is injected after any statement of the dispatch transaction
- **THEN** no task, attempt, mandate or effect from it exists

#### Scenario: Effects require the mandate
- **GIVEN** an attempt whose mandate row is missing (corrupted fixture)
- **WHEN** any effect for that attempt reaches the send gate
- **THEN** it is superseded with `precondition_failed` and nothing is sent

### Requirement: Worktree creation
The core SHALL create the attempt's worktree outside any lane at
`<worktreeRoot>/<repo>.worktrees/<change-id>-g<N>` (default root: the repository's parent; Q3) on
branch `change/<change-id>` for N = 1 and `change/<change-id>-g<N>` otherwise, from the
recorded base commit, as a `probeable` effect whose probe checks path, branch and HEAD.
N SHALL count attempts across tasks for this repository and change. Attempt generation remains
local to each task.

#### Scenario: Fresh dispatch after review discard
- **GIVEN** the first task was discarded at review and its worktree was kept
- **WHEN** the owner dispatches the same change again
- **THEN** the new task starts at generation 1 with suffix `-g2` and the first tree remains intact

#### Scenario: Worktree created from the base commit
- **WHEN** the worktree effect completes for the first attempt of change `x` at base `abc123`
- **THEN** the worktree exists at the expected path on branch `change/x` with HEAD `abc123`

#### Scenario: Interrupted checkout
- **WHEN** the worktree add process is interrupted
- **THEN** the live executor SHALL fail setup and remove only its own partial checkout and unchanged attempt branch after confirming identity
- **AND** a mismatched or duplicate admin claim SHALL leave both checkout and branch intact with an owner-visible warning
- **AND** recovery SHALL never confirm a worktree with an index lock, a worktree lock or a missing index

#### Scenario: A sibling worktree was removed without pruning its registration
- **WHEN** the core verifies removal and a sibling's readable gitdir file points to a missing target
- **THEN** the core SHALL ignore that stale target and leave its registration untouched
- **AND** a live duplicate claim, unreadable metadata or any other resolution error SHALL still prevent removal

#### Scenario: Crash during worktree creation
- **GIVEN** the core crashed with the worktree effect `in_flight`
- **WHEN** recovery runs the probe and finds the path on the expected branch at the base commit
- **THEN** the effect is `done` and the lane start continues

#### Scenario: Inconclusive worktree probe after a setup crash
- **GIVEN** the core crashed with the worktree effect `in_flight`, so the task is still `queued`
- **WHEN** recovery runs the probe and finds anything other than the expected path, branch and HEAD (partial directory, other HEAD, unreadable git state)
- **THEN** the effect is `unknown`, the task moves `queued → outcome_unknown` with reason `setup_unconfirmed` (G-14), nothing is created, deleted or retried, and the owner resolves it with `task.resolveUnknown` (`failed` or `redispatch`) (P5, INV-OUTBOX-002)

#### Scenario: Path or branch already taken
- **WHEN** the target path exists or the branch name is already used
- **THEN** the effect fails definitively, the task becomes `failed(agent_start)` with the conflicting path or branch named, and nothing existing is modified or deleted

### Requirement: Lane start and credential injection
After the worktree exists the core SHALL start the lane through the lane-host capability with a
sandbox profile derived from the mandate and an explicit environment. Credential values for the
mandate's `scope.secrets` refs SHALL be read from the Keychain at this moment, held in memory,
handed to the lane host over its socket, and placed only in the agent's spawn environment
(INV-DISPATCH-011).

#### Scenario: Only mandate-listed secrets reach the agent
- **GIVEN** a mandate listing credential ref `npm` injected as `NPM_TOKEN`, and another credential `gh` in the Keychain
- **WHEN** the lane starts
- **THEN** the fake agent's environment contains `NPM_TOKEN` with the value and contains no value of `gh`

#### Scenario: Injected values are never persisted
- **WHEN** a lane with an injected secret has run a full attempt through verification
- **THEN** an exact-value scan finds the secret in none of: the DB file, the lane journal, core and lane-host logs, outbox payloads, the worktree, the verification environment and evidence

#### Scenario: Credential unreadable at lane start
- **WHEN** the Keychain read of an injected ref fails (denied, missing, invalid)
- **THEN** the lane is not started, the task becomes `failed(agent_start)` naming the ref (never the value), and the credential capability's state for that ref is updated so the owner is asked to fix it

#### Scenario: Secrets are registered for exact-value redaction
- **WHEN** a lane starts with injected values
- **THEN** each value is registered with the credentials capability's exact-value redactor for the lifetime of the lane, and unregistered when the lane is terminal

### Requirement: Session start and first turn
Once the lane host reports the lane ready, the core SHALL enqueue one `once` effect that starts the
agent session in the worktree and sends the first turn, on the attempt's serial key with the attempt
fence. The task SHALL move `queued → running` in the transaction that marks this effect `in_flight`.
The first-turn input SHALL be built by code from the change id, worktree, base commit and fixed lane
rules, and SHALL contain no secret.

#### Scenario: First turn content
- **WHEN** the first turn for change `x` is built
- **THEN** it instructs the agent to apply change `x` per its `tasks.md`, to report through `tt` (`tt report ready` when finished, `tt ask` for questions), not to push, merge or archive, and it passes the redaction filter unchanged

#### Scenario: Agent fails to start
- **WHEN** the adapter reports a start error (binary missing, login required, protocol error)
- **THEN** the task becomes `failed(agent_start)` with the CLI's redacted message, no automatic retry is scheduled, and the worktree is kept

### Requirement: Inbound fencing
Every adapter event and every `tt` call SHALL be accepted only if its (taskId, attemptId,
generation) equals the current attempt bound to the lane connection or `tt.sock` it arrived on and
the attempt is not terminal; otherwise it SHALL be rejected with an audit row and SHALL change no
state (INV-DISPATCH-002).

#### Scenario: Event from a previous generation
- **GIVEN** task T at generation 2, and a late event from generation 1's lane
- **WHEN** the event arrives
- **THEN** it is rejected with `stale_generation`, audited with lane and tuple, and T is unchanged

#### Scenario: Tuple arriving on the wrong lane
- **WHEN** a `tt` call claiming task T arrives on the `tt.sock` of a lane bound to task U
- **THEN** it is rejected with `lane_mismatch` and audited, and neither T nor U changes

#### Scenario: Fuzzed tuples
- **WHEN** at least 10,000 generated events with random tuples, lanes and timings are delivered
- **THEN** every event whose tuple does not match the current attempt of its lane is rejected, and none of them changes state

### Requirement: Agent messages applied once
Agent messages SHALL be applied in journal order exactly once per (laneId, journalOffset), including
messages replayed after a core restart; a message already applied SHALL be acknowledged without
effect (references INV-DISPATCH-007).

#### Scenario: Replayed journal segment
- **GIVEN** offsets 1–50 applied and acknowledged up to 40 before a core crash
- **WHEN** the core restarts and the lane host replays from offset 41
- **THEN** offsets 41–50 are recognised as applied, 51 onward are applied once, and no state change, audit row or effect is duplicated

### Requirement: Lane reports never decide completion
`tt report progress` SHALL update the lane's last progress line; `tt report blocked` SHALL move the
task to `blocked(owner_input)` with the summary; `tt report ready` SHALL only trigger a completion
check. No `tt` call and no adapter event SHALL set `verifying`, `awaiting_review` or `done`.
`tt artifact add` SHALL accept only a path that resolves inside the worktree.

#### Scenario: Agent claims it is done
- **WHEN** the agent runs `tt report ready --summary "all done"` while its turn is still in progress
- **THEN** the task stays `running`, the trigger is recorded, and the completion check starts only after the turn completes

#### Scenario: Artifact path escaping the worktree
- **WHEN** `tt artifact add ../../.ssh/id_ed25519` or a symlink resolving outside the worktree is submitted
- **THEN** it is rejected with `path_outside_worktree`, audited, and nothing is read

### Requirement: Agent requests go through authorization
Every agent request (approval, permission, question) for the current attempt SHALL be passed to the
authorization decision pipeline; `allow` and `deny` decisions SHALL be answered through an
agent-bound send. Requests needing the owner SHALL be handed to the decision-relay capability; if
no decision path is available the request SHALL be declined, never left unanswered (unavailable
means not allowed).

#### Scenario: In-scope request answered by rule
- **WHEN** the agent requests `git status` in its worktree and authorization returns `allow` with rule id `r-7`
- **THEN** an answer effect `accept` is enqueued on the attempt's serial key with the attempt fence and an audit row names decider `r-7`

#### Scenario: No owner path available
- **GIVEN** no decision-relay handler is registered
- **WHEN** a request classified for the owner arrives
- **THEN** it is answered `decline` and audited with decider `code` and audit slug `approval_relay_unavailable` (an audit reason, not a protocol error code)

### Requirement: Agent-bound sends are fenced
Every agent-bound send SHALL be an outbox effect on serial key `attempt:<attemptId>` carrying the
attempt fence and the mandate version as preconditions. Start, turn and answer sends SHALL be
`once`; interrupt SHALL be `idempotent`. No code path SHALL write to an agent outside the outbox
(INV-DISPATCH-010).

#### Scenario: Send superseded by a newer generation
- **GIVEN** a fix-turn effect queued for generation 1
- **WHEN** the owner retries the task (generation 2) before it was claimed
- **THEN** the fix-turn effect becomes `superseded`, and the fake agent of generation 1 receives nothing

#### Scenario: Waiting transitions do not supersede answers
- **GIVEN** two open approval requests A and B in one attempt, with the owner's answer to A queued
- **WHEN** B is answered and resolved first, moving the task `waiting_approval → running → waiting_approval`
- **THEN** the answer to A is still sent, because `controlVersion` did not change

#### Scenario: No direct agent writes
- **WHEN** the dispatch module's code is checked by the repository lint rule for adapter session writes
- **THEN** only outbox executors registered by this module call the adapter's send, respond or interrupt methods

### Requirement: Waiting on the owner is visible
The task SHALL be `waiting_approval` while the current attempt has at least one owner-facing
approval open, `blocked(owner_input)` while it has an open question or a `tt report blocked` with no
answer, and `running` otherwise during work. Each transition into a needs-owner state SHALL be
published with origin data (taskId, attemptId, generation, requestKey or question id).

#### Scenario: Question answered
- **GIVEN** the agent ran `tt ask "Use API v2?"` and the task is `blocked(owner_input)`
- **WHEN** the owner's answer is delivered to that lane and attempt
- **THEN** the task returns to `running` and the answer reaches only that attempt's `tt ask` call

### Requirement: Cancel and send are serialized
An owner cancel SHALL, in one transaction, move the task to `cancelled`, supersede every `pending`
or `claimed` effect on the attempt's serial key, and enqueue an interrupt on the same key. A send
already `in_flight` SHALL finish or resolve by its class rule before the interrupt runs; no send
queued before the cancel SHALL reach the agent (INV-DISPATCH-003).

#### Scenario: Cancel while an approval answer is queued
- **GIVEN** an owner `allow` answer queued (not yet `in_flight`) on `attempt:A`
- **WHEN** the owner cancels the task
- **THEN** the answer is `superseded(cancelled)`, the interrupt is sent, and the fake agent receives the interrupt but never the answer

#### Scenario: Cancel while a fix turn is in flight
- **GIVEN** a fix turn `in_flight` on `attempt:A`
- **WHEN** the owner cancels
- **THEN** the interrupt is sent only after the fix turn's result (or `unknown`), the task is `cancelled`, the lane host is stopped, and the worktree is kept

#### Scenario: Cancel refused in states that are not cancellable
- **WHEN** the owner cancels a task in `finalizing`, `awaiting_merge`, `done`, `failed` or `cancelled`
- **THEN** the command is rejected with `not_cancellable` and nothing changes

### Requirement: Interleavings are explored by model-based tests
A model-based test using the seeded interleaving scheduler and fake agents SHALL explore orderings of
owner answer, owner cancel, agent request cleared, agent exit, core restart, lane-host restart,
verification result and owner retry, and SHALL assert after every step that no send queued before a
committed cancel or retry reached the agent and that at most one agent-bound send per attempt was
`in_flight` (INV-DISPATCH-003).

#### Scenario: Interleaving campaign
- **WHEN** the campaign runs at least 5,000 seeds
- **THEN** violations = 0, and any failure prints a seed that reproduces it

### Requirement: Quiescence before verification
A completion trigger (`turn.completed` or `tt report ready`, deduplicated by (attemptId, generation,
turnId)) SHALL start a quiescence check. The worktree is quiescent when the latest turn has
completed, no item lacks its completion, no agent request is open, and the worktree digest is equal
in two samples one settle interval apart (durable timers, injected Clock).

#### Scenario: Agent still writing after turn completion
- **GIVEN** a completed turn and a process left by the agent that keeps modifying a file
- **WHEN** the two samples differ
- **THEN** no candidate is created, the task stays `running` with the trace line "agent still writing", and sampling continues at the settle interval until two samples match or the budget ends

#### Scenario: Duplicate triggers
- **WHEN** `turn.completed` and `tt report ready` arrive for the same turn
- **THEN** exactly one quiescence check runs

### Requirement: Candidate creation
At quiescence the core SHALL record a candidate: `headSha` (HEAD of the attempt branch),
`dirtyDigest` (porcelain v2 status plus content hashes of every dirty or untracked non-ignored
file), `candidateSha` (a commit of the full worktree built with a temporary index), and `targetSha`
(fetched target branch). Building it SHALL not move any branch, touch the agent's index or files, and
SHALL pin the commit under `refs/talktalk/candidates/<attemptId>/<n>` (INV-DISPATCH-012).

#### Scenario: Unsafe Git storage
- **WHEN** the alternates file differs from the recorded dispatch state or the repository has an unsafe alternates file, a special file or symlink in refs or objects, or a Git command exceeds its deadline
- **THEN** the core SHALL refuse the operation without using its output for a candidate

#### Scenario: Owner checkout borrows Git objects
- **GIVEN** the owner's clone already uses a regular objects/info/alternates file
- **WHEN** the core dispatches and creates a worktree
- **THEN** it SHALL record the file digest and allow the unchanged configuration
- **AND** it SHALL refuse later changes with an owner-readable reason

#### Scenario: A finished lane modifies the repository alternates
- **GIVEN** the first owner dispatch pinned the repository's alternates digest or absence in the core store
- **WHEN** a lane changes the file and ends before another dispatch
- **THEN** the core SHALL refuse the new dispatch before Git reads the repository and explain the change to the owner
- **AND** the dispatch transaction SHALL reject a conflicting baseline even if validation raced the first dispatch

#### Scenario: A Git helper holds a pipe open
- **WHEN** a helper inherits an output pipe and the command deadline expires
- **THEN** the core SHALL kill the dedicated process group and return failure without waiting for EOF or using partial output

#### Scenario: A shared index can block Git
- **WHEN** the admin directory contains a sharedindex.* entry, the index contains a split-index link, or the extension walk misses the checksum boundary
- **THEN** the core SHALL reject the index before reading any shared index and run Git asynchronously with a deadline

#### Scenario: Candidate leaves the lane untouched
- **GIVEN** a worktree with one staged and one untracked file
- **WHEN** the candidate is created
- **THEN** the branch ref, the agent's index file and every worktree file are byte-identical before and after, and the candidate tree contains both files

#### Scenario: Candidate survives garbage collection
- **WHEN** `git gc --prune=now` runs in the repository after candidate creation
- **THEN** `candidateSha` still resolves

### Requirement: Verification hand-off and staleness
The task SHALL move `running → verifying` when a candidate is handed to the verification capability.
A second trigger with the same `candidateSha` SHALL be a no-op. A trigger producing a different
candidate while verification runs SHALL mark that verification stale and cancel it; verification
SHALL restart after the next quiescence (INV-DISPATCH-005).

#### Scenario: Owner edits through the terminal during verification
- **GIVEN** a task `verifying` candidate C1, and the owner changes a file in the worktree from their terminal
- **WHEN** the next quiescence check yields candidate C2 ≠ C1
- **THEN** the C1 verification is cancelled as stale, its result is ignored if it arrives, and verification runs on C2

### Requirement: Dispatch alone decides fix turns
Dispatch SHALL be the only capability that decides whether an automatic fix turn is sent (OD5). It
SHALL consume the verification capability's reports (`verification.result{candidate, outcome:
pass | code_fail | infra_fail | unclear, failureClass?, evidenceRef}`, and finalize's
`merge_conflict` report for a target-moved rebase); verification reports and never decides.

#### Scenario: Verification reports, dispatch decides
- **WHEN** verification reports `code_fail` for the current candidate
- **THEN** the fix turn or `failed(tests)` is chosen by the dispatch reducer and audited with a dispatch rule as decider; the verification capability changed no task state

### Requirement: Automatic fix rounds are bounded
A result classified as a code failure (tests, lint, typecheck) SHALL send a fix turn to
the same session with the redacted failure evidence when automatic fix turns used in the attempt are
fewer than `min(mandate.budget.maxFixRounds, 2)`; otherwise the task SHALL become `failed(tests)`.
Automatic fix turns from any cause, including a merge-conflict rebase, share this budget
(INV-DISPATCH-006).

#### Scenario: Third code failure fails the task
- **GIVEN** an attempt that already used 2 automatic fix turns
- **WHEN** verification reports a code failure again
- **THEN** no fix turn is sent and the task becomes `failed(tests)` with the evidence attached

#### Scenario: Mandate lowers the budget
- **GIVEN** `mandate.budget.maxFixRounds = 1` and one fix turn used
- **WHEN** verification reports a code failure
- **THEN** the task becomes `failed(tests)`

#### Scenario: Mandate cannot raise the budget
- **GIVEN** a mandate with `maxFixRounds = 5`
- **WHEN** verification fails with code failures repeatedly
- **THEN** at most 2 fix turns are sent

#### Scenario: Fix-round count survives restart
- **GIVEN** one fix turn used and a core restart
- **WHEN** verification fails twice more
- **THEN** exactly one more fix turn is sent

#### Scenario: Owner send-back is not an automatic round
- **WHEN** the owner sends a task back from `awaiting_review` with a note
- **THEN** the note is sent as an owner turn and the automatic fix-round count is unchanged

### Requirement: Verification outcomes
On a verification result for the current candidate the core SHALL move the task: pass →
`awaiting_review`; code failure → fix turn or `failed(tests)`; infrastructure error → no fix round,
task stays `verifying` while the verification capability re-runs side-effect-free checks or reports
failure; unclear result of an owner-approved external check → `outcome_unknown(verify_unclear)`.
A result for any other candidate SHALL be ignored and audited.

#### Scenario: Unclear external check
- **WHEN** verification reports `unclear` for an owner-approved external check
- **THEN** the task becomes `outcome_unknown(verify_unclear)` and the check is not re-run automatically

#### Scenario: Re-verification fails after acceptance
- **WHEN** finalize reports that the re-verification of the candidate merged onto a moved target failed
- **THEN** dispatch moves the task `finalizing → failed(tests)` with the evidence attached and sends no fix turn (no automatic fix after acceptance, Q20)

#### Scenario: Result for a stale candidate
- **WHEN** a verification result for candidate C1 arrives after C2 became current
- **THEN** it is ignored, audited, and the task is unchanged

### Requirement: Owner review actions
From `awaiting_review` the owner MAY accept (task → `finalizing`, handed to the verification
capability's finalize), send back with a note (→ `running`, owner turn on the same session), or
discard (`task.discard` → `cancelled`, worktree kept like every terminal task). Send-back SHALL be
refused with `session_ended` if the attempt's session is gone; the owner may then retry.

#### Scenario: Accept hands off to finalize
- **WHEN** the owner accepts a task whose evidence is bound to the current candidate
- **THEN** the task becomes `finalizing` with decider `owner` and the finalize request carries the candidate tuple

#### Scenario: Send-back after the session ended
- **GIVEN** the agent process exited after verification passed
- **WHEN** the owner sends the task back
- **THEN** the command is rejected with `session_ended`, and the review item offers retry

### Requirement: Done requires evidence, acceptance and merge
A task SHALL reach `done` only through `finalizing` after a passing evidence bundle bound to the
current candidate, an owner acceptance and a merge confirmed by the verification capability. No
agent message and no owner "mark result" SHALL set `done` on a `change` task (INV-DISPATCH-001).

#### Scenario: Forged completion
- **WHEN** an adapter event or `tt` call contains any field claiming the task is done, verified or accepted
- **THEN** the task state is unchanged and the attempt's trace shows the report as text only

#### Scenario: Owner marks an unknown change task as done
- **GIVEN** a `change` task in `outcome_unknown`
- **WHEN** the owner submits mark-result `done`
- **THEN** it is rejected with `done_requires_merge`; the owner's options are accept passing evidence (→ `awaiting_review`), `failed`, or re-dispatch

### Requirement: Candidate re-check before final actions
The core SHALL provide a candidate re-check that recomputes `headSha` and `dirtyDigest` of the
attempt's worktree. Any difference from the evidence's candidate SHALL return the task to
`verifying` on a new candidate; finalize SHALL call it before every final action
(INV-DISPATCH-005).

#### Scenario: Worktree changed after acceptance
- **GIVEN** a task in `finalizing` with evidence for candidate C1
- **WHEN** the re-check finds a new dirty file
- **THEN** the final action is not performed, the task returns to `verifying` with a new candidate, and the owner is asked to review again after it passes

### Requirement: Budgets are enforced
When an attempt exceeds `mandate.budget.maxTurns` or `mandate.budget.wallClock`, the core SHALL
enqueue an interrupt and move the task to `failed(timeout)` with the exceeded limit named
(INV-DISPATCH-014).

The wall-clock limit applies to setup, agent work, agent input waits and verification. After a
pass, expiry SHALL preserve review and finalize states including merge conflicts and divergence.
An expired attempt SHALL NOT start a send-back or an automatic rebase turn.

#### Scenario: Deadline before an automatic rebase
- **WHEN** the budget has expired when a merge conflict is reported or before its rebase timer fires
- **THEN** the task stays `blocked(merge_conflict)` with passing evidence, an open owner item and instructions to inspect, cancel and dispatch again, without a new turn or fix round

#### Scenario: Deadline while waiting for review
- **WHEN** the deadline passes in `awaiting_review`
- **THEN** the passing evidence remains available to accept or discard and no interrupt is sent

#### Scenario: Wall-clock budget exhausted while the agent keeps writing
- **GIVEN** a quiescence check that keeps finding changes
- **WHEN** the attempt's wall-clock budget expires on the injected Clock
- **THEN** an interrupt is sent, the task is `failed(timeout)` naming `wallClock`, and no candidate is verified

### Requirement: Unknown outcomes of agent-bound sends
When an agent-bound `once` send becomes `unknown`, the core SHALL first try to resolve it from a
confirmed fact in the lane journal: the outbound record for its (outboxId, claimEpoch) followed by
the agent's response to it. Without one, the task SHALL become `outcome_unknown` with reason
`lane_host_lost` if the lane host is gone or `lost_contact` if it is alive. The send SHALL never be
repeated automatically (INV-OUTBOX-002).

#### Scenario: Journal proves the turn started
- **GIVEN** the core crashed with a fix turn `in_flight`, and the lane host stayed alive
- **WHEN** journal catch-up after restart contains the agent's response to that send
- **THEN** the effect resolves to `done` by confirmed fact and the task continues `running`

#### Scenario: No proof either way
- **GIVEN** the same crash, but the journal holds no response correlated to the send within the resolution window
- **WHEN** the window's durable timer fires
- **THEN** the task becomes `outcome_unknown(lost_contact)`, nothing is re-sent, and the owner's options are inspect, mark failed, accept passing evidence, or re-dispatch

#### Scenario: Evidence collected for the owner
- **GIVEN** a task in `outcome_unknown` whose worktree is intact and whose agent session is gone
- **WHEN** the worktree is quiescent
- **THEN** a candidate is created and verified automatically, its evidence is attached to the unknown item, and the task stays `outcome_unknown` until the owner decides (overview §12.1 Q9)

### Requirement: New generations only by the owner
A new attempt SHALL be created only by an owner command (`task.retry` from `failed`,
`task.resolveUnknown` with resolution `redispatch` from `outcome_unknown`). It SHALL get generation + 1, a new worktree and branch from the target branch's
current tip recorded as its base, and a fresh session; the previous attempt's worktree SHALL be kept
(INV-DISPATCH-004).

#### Scenario: No automatic retry after failure
- **WHEN** a task becomes `failed` for any reason and the clock advances arbitrarily
- **THEN** no attempt is created and no agent-bound send is enqueued

#### Scenario: Retry from a non-owner actor
- **WHEN** a retry command arrives with an actor other than the owner
- **THEN** it is rejected with `not_permitted` and audited

### Requirement: Lanes survive core restarts
Stopping or restarting the core SHALL NOT stop lane hosts or agents. On restart, after the store's
recovery, the core SHALL reconnect every lane whose host answers with its lane id, catch up its
journal, and continue each task from its persisted state (references INV-DISPATCH-007).

#### Scenario: A host stays alive but does not reconnect
- **GIVEN** two running attempts, one with a live host that stops responding
- **WHEN** the reconnect probes, journal catch-up, or attachment time out or reject, lane restoration fails, send resolution times out, or a lane write is refused on a healthy store
- **THEN** the core SHALL keep that agent, mark its lane pending reconnection, open one owner attention item, and continue recovery of the other lane and later hooks
- **AND** another recovery SHALL reuse the open item until the lane reconnects, then clear it without re-sending a turn

#### Scenario: An individual send resolution is refused
- **WHEN** the store refuses an attempt's resolution command on a healthy store
- **THEN** recovery SHALL keep that send unknown, defer only that attempt with its refusal code, and run later hooks
- **AND** an inconclusive fact or an effect that already left unknown SHALL require no deferral

#### Scenario: Store unavailable during recovery
- **WHEN** a recovery write, fallback or send resolution encounters an unavailable or persistently busy store
- **THEN** recovery SHALL stop before later hooks run

#### Scenario: Late journal traffic after a timeout
- **WHEN** journal entries arrive after catch-up or attachment timed out
- **THEN** the core SHALL record the entries and keep the warning until successful attachment or exit classification

#### Scenario: The lane makes progress in the same core process
- **WHEN** a lane pending only a probe advances its task or reports current progress through its bound session
- **THEN** the projection SHALL clear the restart warning and its extra attention count while preserving unrelated owner requests

#### Scenario: A completed turn is recovered after a deferred reconnect
- **GIVEN** only reconnection blocks a running attempt and its agent finishes while the core is down
- **WHEN** the next recovery replays the completed turn with no outstanding items or uncertain sends
- **THEN** the core SHALL resume sampling for verification without sending another turn

#### Scenario: Core restart while the agent works
- **GIVEN** a running attempt whose agent emits 20 messages while the core is down
- **WHEN** the core restarts
- **THEN** the same agent process is still running, the 20 messages are applied once, and the task continues without a new turn being sent

#### Scenario: Core restart while an approval waits
- **GIVEN** a task in `waiting_approval`
- **WHEN** the core restarts
- **THEN** the task is still `waiting_approval` on the same request and no duplicate request or item is created

### Requirement: Unconfirmed lane setup goes to the owner
While a task is still `queued`, a lane setup step (worktree creation or lane-host start) whose
outcome cannot be confirmed after a crash SHALL move the task `queued → outcome_unknown` with reason
`setup_unconfirmed` (G-14). Nothing SHALL be deleted, re-created or re-spawned automatically; the
owner resolves it with `task.resolveUnknown` (P5, INV-OUTBOX-002).

#### Scenario: Lane host start unconfirmed while queued
- **GIVEN** the core crashed after the lane-host spawn was marked `in_flight` and before the lane reported ready, so the task is `queued`
- **WHEN** on restart no lane host answers with the lane id and the spawn has no recorded result
- **THEN** the task becomes `outcome_unknown(setup_unconfirmed)`, no second lane host is spawned, and the owner decides

### Requirement: Lost lanes are classified on recovery
If a lane host does not answer, or reports the agent process exited, the core SHALL classify by the
attempt's state: a turn in progress, an agent-bound send in flight, or an item without completion →
`outcome_unknown` (`lane_host_lost` if the host is gone, `lost_contact` if only the agent exited);
only owner approvals pending with everything else completed → `failed(agent_exit)`; `verifying`
and later states continue without the session.

#### Scenario: Lane host killed mid-turn
- **WHEN** the lane host process is killed while the turn is in progress and the core restarts
- **THEN** the task is `outcome_unknown(lane_host_lost)` and no turn is re-sent

#### Scenario: Agent process dies mid-turn, lane host alive
- **WHEN** the lane host reports the agent exited while a turn was in progress
- **THEN** the task is `outcome_unknown(lost_contact)` and no turn is re-sent

#### Scenario: Agent exits while only waiting on an approval
- **WHEN** the agent exits while the task is `waiting_approval` and every item has completed
- **THEN** the task is `failed(agent_exit)` and its open approvals are superseded through the decision-relay capability

#### Scenario: Session lost while a fix turn would be needed
- **GIVEN** the agent exited during verification
- **WHEN** verification reports a code failure with fix rounds left
- **THEN** no fix turn is sent and the task becomes `failed(agent_exit)` with the evidence attached

### Requirement: Crash and interleaving matrix
Each scenario below SHALL be an automated integration test on a real database file with fake agents
and a crash or restart at the named point; after restart the stated end state SHALL hold and no
agent-bound `once` send SHALL have been delivered twice.

#### Scenario: Crash after dispatch commit, before worktree creation
- **WHEN** the core restarts
- **THEN** the worktree effect runs once and the lane starts

#### Scenario: Crash after lane host spawn, before the first turn is enqueued
- **WHEN** the core restarts
- **THEN** the core reconnects to the live lane host and enqueues the first turn once; no second lane host is spawned for the attempt

#### Scenario: Crash with the first turn in flight
- **WHEN** the core restarts
- **THEN** the turn resolves `done` from the journal, or the task becomes `outcome_unknown(lost_contact)`; the turn is never sent twice

#### Scenario: Crash during quiescence sampling
- **WHEN** the core restarts between the two samples
- **THEN** sampling restarts from a fresh first sample from the persisted timer; no candidate is created from samples taken before the crash

#### Scenario: Crash after candidate creation, before hand-off
- **WHEN** the core restarts
- **THEN** the same candidate (same `candidateSha`) is handed to verification once

#### Scenario: Crash with cancel committed and interrupt pending
- **WHEN** the core restarts
- **THEN** the task is `cancelled`, the interrupt is sent (re-sending it is harmless: `idempotent`), superseded sends stay superseded, and the lane host is stopped

#### Scenario: Lane host restarts while the core runs
- **WHEN** the lane host process dies and the agent exits with it
- **THEN** the lost-lane classification applies immediately, without waiting for a core restart

#### Scenario: Owner answer and agent clearing the request race
- **WHEN** the agent clears an approval request (turn interrupted) while the owner's answer is queued
- **THEN** the answer is superseded by its request precondition and never reaches the agent

### Requirement: Human takeover
The owner MAY open an attempt's worktree in their configured terminal application. The core SHALL
run the open command as the owner outside any lane sandbox, SHALL NOT treat terminal output as a
result, and SHALL pick up file changes only through the next quiescence check (vision P4).

#### Scenario: Owner fixes a file by hand
- **GIVEN** a task in `awaiting_review`
- **WHEN** the owner opens the lane, edits a file and the candidate re-check runs
- **THEN** the task returns to `verifying` on the new candidate

### Requirement: Lane termination keeps the worktree
When a task becomes `cancelled`, `failed` or `outcome_unknown`, the core SHALL stop its lane host
and unregister its injected secrets but SHALL keep the worktree and branch. Only merge cleanup by
the verification capability or the owner's `task.discard` on a terminal task SHALL remove a
worktree (references INV-FINAL-001).

#### Scenario: Failed task keeps its worktree
- **WHEN** a task becomes `failed(tests)`
- **THEN** the lane host is stopped, `tt.sock` is closed, and the worktree and branch still exist

#### Scenario: Owner discards a terminal task
- **WHEN** the owner submits `task.discard` for a `failed` task
- **THEN** the task state is unchanged, the worktree is removed and the local branch deleted, with decider `owner`; `task.discard` in a state other than `failed`, `cancelled`, `outcome_unknown` or `awaiting_review` is rejected with `not_terminal`

### Requirement: Lane projection without polling
On every committed change the core SHALL publish the lane projection: task state, `since`, reason,
generation, fix rounds used and allowed, last progress line, open owner items count and current
candidate. It SHALL produce no periodic status turns and SHALL never ask the agent for status
(vision P1).

#### Scenario: Progress line updates the row
- **WHEN** the agent runs `tt report progress --summary "3/13 tasks"`
- **THEN** the projection's last progress line changes in the same commit and is published to subscribers

#### Scenario: No status polling of agents
- **WHEN** an attempt runs for any duration on the fake clock with no agent output
- **THEN** the core sends the agent no message other than those listed as agent-bound sends

### Requirement: Automatic decisions and their authorization scope
Code SHALL decide only: the dispatch gate (refusal names reasons; the owner fixes or picks another
instance), quiescence (uncertain → stays `running`), fix turns within the mandate's budget,
budget exhaustion, resolution of unknown sends by confirmed journal facts, and recovery
classification (uncertain → `outcome_unknown`). Each SHALL be audited with its rule or code-path
decider; anything else goes to the owner.

#### Scenario: Ambiguous failure class is not a fix round
- **WHEN** verification reports a failure whose class is neither code nor infrastructure
- **THEN** no fix turn is sent and the task becomes `outcome_unknown(verify_unclear)` for the owner

### Requirement: Critical errors
The conditions in the scenarios below SHALL never happen. Each SHALL be covered by at least one
automated test, named with its invariant id, that fails if it happens.

#### Scenario: Completion and evidence failures are caught
- **WHEN** the suite runs
- **THEN** tests fail on `done` without evidence + acceptance + merge (INV-DISPATCH-001), verification of a non-quiescent worktree or a final action after `headSha`/`dirtyDigest` changed (INV-DISPATCH-005), a candidate that mutates the lane (INV-DISPATCH-012), and an agent message moving the task to `verifying`, `awaiting_review` or `done`

#### Scenario: Fencing failures are caught
- **WHEN** the suite runs
- **THEN** tests fail on a stale or mismatched event applied (INV-DISPATCH-002), a send reaching the agent after a committed cancel or retry (INV-DISPATCH-003), an agent write outside the outbox (INV-DISPATCH-010), and two active attempts or lanes for one change (INV-DISPATCH-008)

#### Scenario: Retry and budget failures are caught
- **WHEN** the suite runs
- **THEN** tests fail on any automatic resend of an unknown send (INV-OUTBOX-002), any attempt not created by the owner (INV-DISPATCH-004), more fix turns than `min(maxFixRounds, 2)` (INV-DISPATCH-006), and work continuing past a budget (INV-DISPATCH-014)

#### Scenario: Isolation and durability failures are caught
- **WHEN** the suite runs
- **THEN** tests fail on a secret outside memory and the spawn environment or a secret not in the mandate (INV-DISPATCH-011, INV-CRED-001), a dispatch of an uncommitted or invalid change (INV-DISPATCH-013), a lane started without a mandate (INV-AUTHZ-003), a core restart that stops a lane or applies a journal message twice (INV-DISPATCH-007), and a worktree removed without merge or owner discard (INV-FINAL-001)

#### Scenario: Silent waiting is caught
- **WHEN** the suite runs
- **THEN** a test fails if any attempt waits on the owner without a published needs-owner transition, or any agent request stays unanswered without an owner item

### Requirement: Acceptance metrics
The change SHALL be accepted only when every mechanism count below holds on the test suite and the
step-07 targets are recorded for the eval set. Targets are counts and rates, never time (AGENTS.md
R7); step-07 targets are proposals the owner confirms at sign-off. A metrics command SHALL print
each count with its target and exit non-zero on a miss.

#### Scenario: Fencing metrics
- **WHEN** ≥ 10,000 fuzzed inbound events and ≥ 5,000 interleaving seeds run
- **THEN** stale events applied = 0 and sends delivered after a committed cancel or retry = 0

#### Scenario: Durability metrics
- **WHEN** ≥ 1,000 seeded crash-and-restart runs of full attempts complete
- **THEN** agent-bound `once` sends delivered twice = 0, journal messages applied twice or skipped = 0, lanes stopped by a core restart = 0

#### Scenario: Verification-gate metrics
- **WHEN** the quiescence race suite and the fix-round suite run
- **THEN** verifications started on a non-quiescent worktree = 0, final actions without re-verification after a candidate change = 0, fix turns beyond `min(maxFixRounds, 2)` = 0

#### Scenario: Secret metric
- **WHEN** the exact-value scan runs after every lane test that injects a secret
- **THEN** secret occurrences outside process memory and the agent's spawn environment = 0

#### Scenario: Step-07 supervision targets against the baseline
- **WHEN** the step-07 eval set (real changes, H2) runs through talktalk
- **THEN** owner progress asks per change = 0 (baseline 0.55, `B:statusPolls.manualPollsPerLane`), status turns the owner must read = 0 (baseline 6.92 per lane, `B:statusPolls.allStatusChecksPerLane`), and human-relayed verification returns = 0 (baseline 137, `B:relays.verificationReturns`)

#### Scenario: Step-07 rework and evidence targets against the baseline
- **WHEN** the same eval set runs
- **THEN** changes returned to the owner for rework (failed after automatic fix rounds, or sent back after review) ≤ 26% (baseline 52%, `B:rework.allAgents.rate`), changes needing three or more returns ≤ 8% (baseline 16%, `B:rework.allAgents.returnedThreeOrMore`), "done" decided by an independent check = 100% (baseline 87%, `B:verification.independentShare`), and `outcome_unknown` in fault-free runs = 0
