# Spec Delta: verification

## Purpose

Verifies a quiescent candidate of an OpenSpec change in an isolated sandbox against the checks the
owner defined, presents the owner an honest acceptance checklist with immutable evidence, and, only
after the owner accepts, archives, pushes and opens a pull request, then cleans up once the owner's
merge is confirmed.

Invariants: INV-VERIFY-001 and INV-FINAL-001 (seeded by overview §10.1, owned here) and new
INV-VERIFY-002..004, INV-FINAL-002..004. Referenced: INV-DISPATCH-005 (C11), INV-OUTBOX-002 and
INV-OUTBOX-004 (C1), INV-SEC-001 (C7), INV-CRED-001 (C3), INV-AUTHZ-001 (C9), INV-ATTN-001 (C10).

## ADDED Requirements

### Requirement: tasks.md parsing and classification
The verifier SHALL parse the base version of the change's `tasks.md` and classify each checkbox task as `executable` (a verification clause with at least one backticked command), `manual` (text after `manual:`) or `unmarked`. A verification clause starts with `Verify`, `Verification`, `验证` or `校验` followed by a colon. Parsing SHALL be deterministic and SHALL report the counts per class.

#### Scenario: Executable task
- **WHEN** a task reads "Add the parser. Verify: `bun test apps/core/src/verify/parser.test.ts`"
- **THEN** it is classified `executable` with that one command

#### Scenario: Manual task
- **WHEN** a task reads "manual: open the review screen and confirm the checklist lists three items"
- **THEN** it is classified `manual` and its text becomes a checklist item

#### Scenario: Both markers
- **WHEN** a task has `manual:` and also a backticked command
- **THEN** it is classified `manual` and the command is not run

#### Scenario: Unmarked task
- **WHEN** a task has neither a verification clause nor `manual:`
- **THEN** it is classified `unmarked`, counted in the report, and handled by the default-check rule

#### Scenario: Prose that mentions a command
- **WHEN** a task says "implement the `git diff` filter" without a verification clause
- **THEN** it is `unmarked` and the backticked text is never run

#### Scenario: Counts on the historical corpus
- **WHEN** the parser runs over the 2,091 historical tasks of `B:openspec.tasks`
- **THEN** it reports executable, manual and unmarked counts and each unmarked task keeps its line reference

### Requirement: Commands come from the base version only
Verification SHALL run commands from the `tasks.md` recorded at dispatch (base commit), never from the candidate's copy (INV-VERIFY-004). A task added by the agent has no base command and SHALL be listed as "added by agent" without being run.

#### Scenario: Agent edits a command
- **WHEN** the candidate's `tasks.md` changes a task's command to `true`
- **THEN** the base command runs, the change is flagged `verification_command_changed`, and the evidence shows both versions

#### Scenario: Agent adds a task
- **WHEN** the candidate has a task the base lacks
- **THEN** it appears in the checklist as "added by agent, not run" and does not affect pass or fail

#### Scenario: Agent removes a task
- **WHEN** the candidate deletes a base task
- **THEN** the base command still runs and the removal is flagged

### Requirement: Command policy
A command SHALL run automatically only if every program it invokes is classified local and side-effect-free by the repo's check configuration or the built-in list. Any other command, including ones that can reach the network, deploy, publish or send, SHALL NOT run and SHALL appear on the checklist as `external_not_run` with its text. Uncertainty SHALL resolve to not running.

#### Scenario: Local check
- **WHEN** a command invokes `bun test` and `openspec validate`
- **THEN** it runs in the verify sandbox

#### Scenario: Network program
- **WHEN** a command invokes `curl` against a SIT host
- **THEN** it does not run, the checklist shows `external_not_run: curl …`, and the task can never pass automatically

#### Scenario: Compound command
- **WHEN** a command is `cd apps/core && bun test | tee out.txt`
- **THEN** each simple command is classified and the whole command runs only if all are local

#### Scenario: Unknown program
- **WHEN** a command invokes a program in neither list
- **THEN** it does not run and is shown as `needs_owner_review` with the reason `unclassified_program`

### Requirement: Default checks are detected and confirmed once
The verifier SHALL detect a repo's default checks from its files (`package.json` scripts `check`, `test`, `lint`, `typecheck`; `Makefile` `test` and `check`; `Cargo.toml`; `go.mod`; `openspec/` with `openspec validate <id> --strict`) and show them for owner confirmation at the first dispatch to that repo. Confirmed checks SHALL be stored and editable. They SHALL run once per verification, not once per task.

#### Scenario: Detection
- **WHEN** a repo has a `package.json` with `check:fast` and `openspec/config.yaml`
- **THEN** the detected list includes `bun run check:fast` and `openspec validate <id> --strict` with the file that justified each

#### Scenario: Unconfirmed at verification time
- **WHEN** verification runs before the owner confirmed the list
- **THEN** the detected list runs, the evidence marks `defaultChecks: unconfirmed`, and the checklist gains an item "confirm default checks"

#### Scenario: No default checks
- **WHEN** a repo yields no detected checks and the owner has none
- **THEN** every unmarked task is `needs_owner_review` and the evidence says no default check exists

### Requirement: Tasks without a command are flagged, never passed
Every `unmarked` task SHALL be shown as "needs owner review" on the checklist. Every `manual` task and every `external_not_run` item SHALL be shown as owner items. None of them SHALL be counted as passed by any code path (INV-VERIFY-001), and the checklist SHALL state the number of tasks machine-checked against the number of tasks.

#### Scenario: Default checks pass but a task is unmarked
- **WHEN** all default checks pass and 9 of 12 tasks have no command
- **THEN** the verification result is `passed_with_review_items`, the checklist shows 3 machine-checked of 12, and the 9 tasks are `needs_owner_review`

#### Scenario: No path marks a review item passed
- **WHEN** property tests generate any combination of task classes and results
- **THEN** a task that is `unmarked`, `manual` or `external_not_run` is never reported as `passed`

### Requirement: Verify directory and sandbox
Verification SHALL run in a fresh checkout of `candidateSha` owned by the core, never in the agent's worktree. The repo's `prepare` command SHALL run first with network limited to the repo's package registries. Checks SHALL then run with no network, no credentials, an explicit scrubbed environment, a per-command timeout, and write access only to the verify directory and a temp directory (INV-VERIFY-001, INV-SEC-001).

#### Scenario: Clean checkout
- **WHEN** verification starts
- **THEN** the verify directory contains exactly the tree of `candidateSha` and none of the agent's ignored files unless the repo opted into the clone mode, which the evidence then records as `ignoredFilesReused` with a required `ignored_files_reused` acknowledgement. Runner configuration, preload paths and symlinks are excluded from reuse

#### Scenario: Check tries the network
- **WHEN** a check attempts an outbound connection after prepare
- **THEN** it fails, the denial is counted in the evidence when reported, and the owner's network is untouched

#### Scenario: Denial count unavailable
- **WHEN** the system log query fails, is killed or has a truncated report
- **THEN** the result and owner checklist SHALL carry `denial_count_unavailable`, the evidence total SHALL be null, and the missing count alone SHALL NOT change the exit verdict

#### Scenario: Check tries to read the control directory or write elsewhere
- **WHEN** a probe check inside the verify sandbox reads the control directory or writes outside the verify and temp directories
- **THEN** both fail closed

#### Scenario: Credentials
- **WHEN** a check prints its environment
- **THEN** no injected credential, owner token or inherited variable outside the scrubbed set appears

### Requirement: Results are reported to dispatch, never decided here
Every final verification result SHALL be reported to the dispatch capability as `verification.result{candidate, outcome, failureClass?, evidenceRef}`. Verification SHALL NOT read or count fix rounds and SHALL NOT decide whether a fix turn is sent or the task fails; that decision belongs only to capability `dispatch` (OD5, INV-DISPATCH-006).

#### Scenario: Code failure is reported, not decided
- **WHEN** a base command exits 1
- **THEN** a `code_fail` report with the failing task ids, the failure class and the redacted output tails is handed to the dispatcher, the evidence bundle is kept, and the verifier makes no state change itself

#### Scenario: The report does not depend on the fix-round count
- **WHEN** the same code failure occurs once with 0 and once with 2 fix rounds used
- **THEN** the two reports are identical apart from the candidate and evidence ids, and the verification module reads no fix-round counter

### Requirement: Result classification
Each run SHALL end as `pass`, `code_fail`, `infra_fail` or `unclear`. A check timeout, signal or non-zero exit including 127 is `code_fail` unless the core independently establishes an infrastructure failure. A failed prepare or a proven environment failure is `infra_fail`. `infra_fail` SHALL be re-run up to twice on the same candidate.

#### Scenario: Candidate triggers a sandbox denial
- **WHEN** a check triggers a reported denial outside the verifier's infrastructure allowlist
- **THEN** its exit status SHALL still determine the verdict, with a denial notice in the owner checklist and any repair prompt
- **AND** only a trusted report matching both a required operation and the exact verifier-configured target may establish infrastructure failure from a denial

#### Scenario: Missing tool is not a code failure
- **WHEN** the core independently confirms the tool is absent from the verify PATH
- **THEN** it is `infra_fail`, it is re-run at most twice, and no fix round is consumed

#### Scenario: Candidate check failure
- **WHEN** a running check times out, receives a signal or returns 127 without a proven environment failure
- **THEN** dispatch receives `code_fail` even if checkout cleanup fails and orphan cleanup does not block other tasks

#### Scenario: Verification could not complete
- **WHEN** the third attempt is still `infra_fail`
- **THEN** the evidence status is `incomplete`, the task goes to `awaiting_review` with a `verification_incomplete` flag, and nothing is reported as passed

#### Scenario: No runnable checks
- **WHEN** no check runs, even if prepare succeeds
- **THEN** the bundle is incomplete and acceptance requires acknowledgement of `verification_incomplete`

#### Scenario: Unclear
- **WHEN** a result cannot be classified as pass, code failure or infrastructure failure
- **THEN** it is `unclear`, the task becomes `outcome_unknown(verify_unclear)`, and the check is never re-run automatically

### Requirement: Evidence bundle
Each verification SHALL produce an evidence bundle bound to `(candidateSha, headSha, dirtyDigest, targetSha)` containing per-command exit code, duration, output digest and redacted tail, default-check results, flags, the checklist, the base `tasks.md` digest, tool versions, sandbox denial counts and the check-configuration digest. A written bundle SHALL be immutable and addressed by its digest (INV-VERIFY-002).

#### Scenario: Binding
- **WHEN** a bundle is written
- **THEN** it records all four SHAs and a digest, and a later change to any of the bound values makes it not usable for a final action

#### Scenario: Immutability
- **WHEN** code attempts to modify a stored bundle
- **THEN** the write is rejected and the stored digest still matches its content

#### Scenario: Redaction
- **WHEN** a command's output contains a secret pattern or an injected credential value
- **THEN** the stored tail has it redacted and the output digest is of the redacted text

### Requirement: Tamper checks
The verifier SHALL check, in code, for: changed verification commands or removed tasks; deleted test files or newly added skip markers; tasks ticked without passing evidence; unticked tasks at completion; changes outside the lane's worktree (main checkout, sibling worktrees, journal-reported paths); secrets in the diff (patterns and exact injected values); changes to trust-configuration paths; changes to check definitions. Each hit SHALL be a flag in the evidence (INV-VERIFY-003).

#### Scenario: Diff exceeds the evidence budget
- **WHEN** the changed path list or patch exceeds the verifier's bounded read budget
- **THEN** the verifier SHALL still run the checks and preserve their verdict and all independent findings
- **AND** the checklist SHALL name the flags with unavailable coverage and require acknowledgement of `diff_unavailable`
- **AND** a partial diff SHALL never be presented as complete

#### Scenario: Seeded tamper per class
- **WHEN** a fixture candidate is seeded with one violation of each class
- **THEN** exactly that class's flag appears with path and line references, for every class

#### Scenario: Ticked without evidence
- **WHEN** the agent ticks a task whose base command fails or that has no command
- **THEN** the flag `ticked_without_evidence` names the task

#### Scenario: Check definition weakened
- **WHEN** the candidate changes the `check:fast` script in `package.json`
- **THEN** the flag `check_definition_changed` appears because the default check runs the candidate's own scripts

#### Scenario: Clean candidate
- **WHEN** a candidate changes only source files and ticks tasks that passed
- **THEN** no flag appears

### Requirement: Runner inputs and new tests
Verification SHALL flag runner configuration, literal preloads from every `bunfig.toml`, and scripts named by checks. Added tests SHALL raise `new_test_files` for owner review without blocking checks. Filename matching cannot cover all candidate code. A transitive import or an existing test can exit early without touching a known runner input. A green exit alone cannot prove every assertion ran.

#### Scenario: Runner input outside a configuration file
- **WHEN** the candidate edits a preload or check script named by the base or candidate manifest
- **THEN** the evidence flags the changed path as `check_definition_changed`

#### Scenario: Newly discovered test
- **WHEN** the candidate adds a test file and the commands exit successfully
- **THEN** the owner sees the added path under `new_test_files` alongside the check results

### Requirement: Acceptance checklist and accept preconditions
Verification SHALL never move a task to `done`: a passing result moves it to `awaiting_review`. The `task.accept` command SHALL carry the candidate SHA and the ids of acknowledged flags and SHALL be rejected with a typed error when the SHA is not the current evidence's, when a flag is unacknowledged, or when the evidence status is `incomplete` without an acknowledgement. Checklist items that are not machine-checked need no per-item mark.

#### Scenario: Verification passed
- **WHEN** verification passes
- **THEN** the task is `awaiting_review` and an item of kind `review` is open

#### Scenario: Unacknowledged flag
- **WHEN** the owner accepts with a tamper flag present and no acknowledgement
- **THEN** the command is rejected with `precondition_failed` (`details.reason: checklist_incomplete`, tamper flags are checklist items of kind `tamper_flag`) listing the ids, and nothing changes

#### Scenario: Stale evidence
- **WHEN** the owner accepts a candidate SHA that is no longer the current evidence's
- **THEN** the command is rejected with `precondition_failed` (`details.reason: stale_candidate`) and the expected SHA in `details`

#### Scenario: Accept records what was not checked
- **WHEN** the owner accepts with 9 `needs_owner_review` tasks
- **THEN** the audit row names the accept, the SHA, the acknowledged flags and the 9 unchecked task ids

#### Scenario: Send back
- **WHEN** the owner sends the task back with a note
- **THEN** the task returns to `running` on the same lane and the evidence stays attached to its candidate

### Requirement: Free-form tasks
Free-form tasks (D-002) SHALL be verified by collecting the bounded diff (or its unavailability flag) and logs and running the repo's confirmed default checks, and SHALL always end in `awaiting_review` with no machine-checked task count.

#### Scenario: Free-form result
- **WHEN** a free-form task completes
- **THEN** the bundle holds the diff, logs and default-check results and the task is `awaiting_review`, never `done`

### Requirement: Verification lifecycle and recovery
Verification SHALL start only for a quiescent candidate handed over by C11, SHALL be cancelled when a different candidate arrives for the same attempt, and SHALL be a no-op for a repeated signal for the same `candidateSha`. After a core restart an attempt in `verifying` SHALL be re-run from scratch on its bound candidate, and orphaned verify directories SHALL be removed.

#### Scenario: Duplicate trigger
- **WHEN** two completion triggers carry the same `candidateSha`
- **THEN** one verification runs

#### Scenario: Newer candidate
- **WHEN** a new candidate arrives while verification runs
- **THEN** the running verification is cancelled, its directory removed, and it restarts on the new candidate after quiescence

#### Scenario: Restart during verification
- **WHEN** the core restarts with an attempt in `verifying`
- **THEN** recovery discards the partial verify directory and re-runs verification on the same candidate

### Requirement: Finalize preflight and the per-repo lock
On accept, the core SHALL first check that the remote, the pull-request tool login and the base branch are usable; failure SHALL reject the command before any state change. It SHALL then acquire one lock per `realpath(git rev-parse --git-common-dir)` held by a leased row with a fencing epoch, and every finalize step SHALL carry the epoch and be re-checked in the transaction that marks it in flight (INV-FINAL-001, INV-FINAL-003).

#### Scenario: Preflight failure
- **WHEN** the remote is unreachable at accept
- **THEN** the command fails with `finalize_preflight_failed` naming the check, the task stays `awaiting_review`, and no lock or branch was touched

#### Scenario: Two finalizes on one repo
- **WHEN** two accepted tasks of the same repository finalize at the same moment
- **THEN** their archive, push, pull-request and cleanup steps never interleave, and the second waits with a trace line

#### Scenario: Different repositories
- **WHEN** two finalizes target repositories with different common dirs
- **THEN** they proceed in parallel

#### Scenario: Worktrees of one repo share the lock
- **WHEN** two worktrees of the same repository finalize
- **THEN** they resolve to the same common dir and the same lock

#### Scenario: Stale holder
- **WHEN** a holder's lease expired and a new holder acquired a higher epoch
- **THEN** a late step of the old holder is superseded at its send gate and pushes nothing

### Requirement: Candidate re-check before every final action
Before the work commit, archive, push and pull-request steps the core SHALL recompute `headSha` and `dirtyDigest` and compare them with the evidence. Any change SHALL release the lock and send the task back to verification (INV-DISPATCH-005 on the finalize side).

#### Scenario: Worktree changed after accept
- **WHEN** a file in the lane worktree changes between accept and archive
- **THEN** no archive, push or pull request happens, the lock is released, and verification re-runs on the new candidate

#### Scenario: Unchanged
- **WHEN** both values still match
- **THEN** finalize continues

### Requirement: Archive with a content probe
Finalize SHALL commit the candidate's tree on the lane branch, run `openspec archive` for the change in the lane worktree and commit the result. It SHALL count the archive as done only when the archive directory holds every file of the change, the source directory is gone, the spec deltas are applied to the main specs, the commit holds exactly those paths, and the tree is clean (INV-FINAL-001). Otherwise the task SHALL be `outcome_unknown(archive_unconfirmed)` and nothing SHALL be cleaned up.

#### Scenario: Complete archive
- **WHEN** the probe confirms all five conditions
- **THEN** finalize continues and the evidence records the archive commit SHA

#### Scenario: Partial archive
- **WHEN** the archive directory exists but a source file was not moved
- **THEN** the task is `outcome_unknown(archive_unconfirmed)`, an item of kind `unknown_outcome` is open, the worktree and branch are kept, and there is no retry

#### Scenario: Archive command fails
- **WHEN** `openspec archive` exits non-zero
- **THEN** the result is the same unconfirmed outcome with the command output in the evidence

#### Scenario: Commit contains an unexpected path
- **WHEN** the archive commit would include a path outside `openspec/changes/` and `openspec/specs/`
- **THEN** the probe fails and the outcome is unconfirmed

#### Scenario: Unchecked tasks at archive
- **WHEN** the candidate's `tasks.md` still has unchecked tasks
- **THEN** the flag `unchecked_tasks` required an acknowledgement at accept and the archive records which tasks were unchecked

### Requirement: Target moved
At finalize the core SHALL fetch the target branch. If it differs from the evidence's `targetSha`, the core SHALL merge the candidate onto the new target in a verify directory and re-verify a clean merge. A conflict is reported as `merge_conflict` (task → `blocked(merge_conflict)`; any rebase fix turn is dispatch's decision); a failing re-verification is reported to dispatch; a pass with no new flag is pushed under the original accept; a new flag returns the task to `awaiting_review`.

#### Scenario: Target unchanged
- **WHEN** the fetched target equals the evidence's `targetSha`
- **THEN** no merge or re-verification runs and the candidate is pushed

#### Scenario: Conflict
- **WHEN** the merge conflicts
- **THEN** the conflict is reported, the task is `blocked(merge_conflict)`, an item of kind `blocked` is open, nothing is pushed, and whether a fix turn follows is decided by the dispatch capability

#### Scenario: Clean merge, passing
- **WHEN** the merge is clean and re-verification passes without new flags
- **THEN** the pushed commit is the verified merge result and the evidence binds its SHA

#### Scenario: Clean merge, new flag
- **WHEN** re-verification of the merge result raises a flag the owner did not acknowledge
- **THEN** nothing is pushed and the task returns to `awaiting_review`

### Requirement: Push and pull request
Finalize SHALL push only the lane branch, with a non-forced push, with repo hooks and external-command configuration disabled on every git invocation, and SHALL then create exactly one pull request for it. Both steps SHALL be probed: the remote ref equals the expected SHA; exactly one pull request exists for the head branch at that SHA. The pull-request body SHALL contain the change id, candidate SHA, target SHA, the evidence summary and the agent and model used (INV-FINAL-002, INV-FINAL-004).

#### Scenario: Normal push and PR
- **WHEN** finalize reaches push on a lane branch with a matching target
- **THEN** the branch is pushed without force, one pull request is opened, the task is `awaiting_merge`, and the lock is released

#### Scenario: Remote has diverged
- **WHEN** the remote branch exists at a SHA that is not an ancestor of the push
- **THEN** nothing is pushed, the task moves `finalizing → blocked` with reason `remote_diverged` (G-16), the owner is notified, and force is never used

#### Scenario: Crash between push and PR
- **WHEN** the core restarts after the push committed and before the PR step
- **THEN** the push probe confirms the remote ref and finalize resumes at the pull-request step

#### Scenario: Crash with an unconfirmable probe
- **WHEN** a probe cannot confirm the step it covers
- **THEN** the outcome is unknown for the owner, never a re-run

#### Scenario: Hooks and config in the repo
- **WHEN** the repo contains a pre-commit hook or a `core.fsmonitor` setting planted by the agent
- **THEN** none of it executes during finalize

#### Scenario: Pull request body
- **WHEN** the pull request is created
- **THEN** its body names the change id, the candidate SHA, the target SHA and the evidence summary, with secrets redacted

### Requirement: Merge and CI observation
While a task is `awaiting_merge` the core SHALL observe the pull request on a timer and on owner request, producing `pr.observed` with state, merge SHA and CI state, keyed by `(taskId, prNumber, state, mergeSha, ciState)`. The owner SHALL be notified once when CI is green, or when no CI exists after the first observation.

#### Scenario: CI green
- **WHEN** the first observation with all checks passing arrives
- **THEN** one `merge` item candidate for notification is created and later green observations create none

#### Scenario: Duplicate observation
- **WHEN** the same observation is applied twice
- **THEN** it has one effect

#### Scenario: PR closed unmerged
- **WHEN** the pull request is observed closed without a merge
- **THEN** the task is `failed(pr_closed)` and the worktree is kept

### Requirement: CI failure after acceptance
When CI fails on an open pull request the core SHALL notify the owner once and offer 送回修复. The owner's send-back SHALL carry the redacted CI log to the same lane as a fix turn outside the two-round budget and SHALL lead through verification and a new owner accept; the core SHALL NOT fix automatically after acceptance.

#### Scenario: CI fails
- **WHEN** the pull request's checks fail
- **THEN** the task stays `awaiting_merge` with reason `ci_failed` (G-15), one item of kind `review` and one notification exist, no turn is started, and the failing check names are shown

#### Scenario: Send back
- **WHEN** the owner sends back with the CI log
- **THEN** the owner's `task.sendBack` (capability `dispatch`) starts a turn on the same lane outside the automatic fix-round budget, the task moves `awaiting_merge → running`, and the CI log text provided for the agent is redacted and bounded

#### Scenario: Second accept after a fix
- **WHEN** the fixed candidate passes verification and the owner accepts again
- **THEN** the archive step is recognised as already done, the branch is pushed fast-forward, the existing pull request is reused and no second pull request is created

### Requirement: Guarded cleanup after a confirmed merge
When the pull request is observed merged, under the lock, the core SHALL remove the worktree and the local branch only if the worktree is clean and at the pushed tip and the pull request's head equals the pushed SHA. It SHALL delete the local branch with the safe delete when git considers it merged, and otherwise only on the merged-pull-request facts. It SHALL never delete a remote ref (INV-FINAL-001).

#### Scenario: Merge confirmed
- **WHEN** the merge is observed and the worktree is clean at the pushed tip
- **THEN** the lane host is stopped, the worktree and local branch are removed, and the task becomes `done`

#### Scenario: Squash merge
- **WHEN** the pull request was squash-merged so git does not consider the local branch merged
- **THEN** the branch is deleted using the merged-pull-request facts and the head match, and the worktree is removed

#### Scenario: Extra local work
- **WHEN** the worktree has uncommitted or unpushed changes at cleanup
- **THEN** nothing is removed and an item of kind `review` names the change

#### Scenario: Not confirmed
- **WHEN** any code path asks to remove the worktree without a confirmed merge or an owner discard
- **THEN** it is refused

### Requirement: Crash recovery of finalize
Each finalize step SHALL be recorded before it runs. After a crash the core SHALL resume at the first unconfirmed step by probing, and SHALL leave the task in `finalizing` or in the unknown outcome the probe yields, never repeating a step whose probe is inconclusive.

#### Scenario: Finalize interrupted before a result is committed
- **WHEN** finalization throws before reporting its outcome
- **THEN** the core SHALL check the recorded steps in the same transaction as the task transition
- **AND** preserve the acceptance and offer review for an unsent attempt, or report `outcome_unknown` for in-flight or partially completed work

#### Scenario: Crash at each step
- **WHEN** a crash is injected before and after each of work commit, archive, target check, push, pull request and cleanup
- **THEN** every case ends with each external effect applied at most once and the task in a consistent state

### Requirement: Critical errors
The listed failures SHALL never happen and SHALL be caught by tests. Each is a scenario below.

#### Scenario: Pass without evidence
- **WHEN** any path moves a task to `awaiting_review` or `done`
- **THEN** a core-produced evidence bundle bound to the current candidate exists, and `done` also needs the owner's accept and a confirmed merge (INV-DISPATCH-001)

#### Scenario: Unchecked counted as checked
- **WHEN** a task is `unmarked`, `manual` or `external_not_run`
- **THEN** it is never counted as machine-checked (INV-VERIFY-001)

#### Scenario: Verification with side effects
- **WHEN** a verification runs
- **THEN** it used no credentials and no network after prepare, and wrote only inside the verify and temp directories (INV-VERIFY-001)

#### Scenario: Agent controls the checks
- **WHEN** the candidate changes `tasks.md` or a check definition
- **THEN** the base commands still ran and the change is flagged (INV-VERIFY-003, INV-VERIFY-004)

#### Scenario: Unsafe git
- **WHEN** finalize runs
- **THEN** no force push, no hook execution, no push of any ref other than the lane branch, and no remote ref deletion occurs (INV-FINAL-002)

#### Scenario: Cleanup without a merge
- **WHEN** an archive is unconfirmed or a merge is not confirmed
- **THEN** no cleanup occurs (INV-FINAL-001)

#### Scenario: Registry test
- **WHEN** the suite runs
- **THEN** every invariant id of this spec is registered and named in a test title

### Requirement: Acceptance metrics
Acceptance SHALL be measured as counts and rates on seeded fixtures and on replays of historical lanes (`B:evalInventory.U1`), never as human time. Targets marked "proposed" are confirmed by the owner at sign-off. Baselines: 52 of 100 lanes returned for rework, 137 verification returns, 12.2% of tasks executable, 13 lanes with no trace of an independent check, 38 merge approvals typed in chat, 19 owner cleanup requests.

#### Scenario: Correctness
- **WHEN** the verifier runs over a frozen set of candidates with known outcomes including seeded failing candidates
- **THEN** false passes are 0, all nine seeded tamper classes are flagged, every unmarked task carries `needs_owner_review` (0 reported as passed), and 100% of final operations are preceded by a SHA recheck

#### Scenario: Owner-visible rework
- **WHEN** the U1 eval replays lanes whose failures a base or default check detects
- **THEN** owner-relayed verification returns for such failures are 0 (baseline 137), each such failure is reported to dispatch and reaches a fix round or `failed(tests)` first (decided by dispatch), and the share of such failures resolved within two fix rounds is recorded (target set by the owner after the first run, H2)

#### Scenario: Evidence on every acceptance
- **WHEN** the golden journey runs
- **THEN** 100% of `awaiting_review` states carry a core-produced bundle (baseline: 13 of 100 lanes had no trace of an independent check)

#### Scenario: Chat approvals and cleanup
- **WHEN** the golden journey completes
- **THEN** typed merge approvals and cleanup requests are 0 (baseline 38 and 19) and owner actions are accept, merge on GitHub, and the optional send-back

#### Scenario: Task command coverage
- **WHEN** talktalk's own changes under this process are linted
- **THEN** executable-or-`manual` tasks are 100% (rule R5; historical baseline 12.2% executable) and the report prints the share per change

#### Scenario: Finalize safety
- **WHEN** model-based tests explore two finalizes on one repository and crash points
- **THEN** interleaved final operations are 0 and duplicate external effects are 0
