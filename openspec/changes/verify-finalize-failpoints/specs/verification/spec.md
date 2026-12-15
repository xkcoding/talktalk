## ADDED Requirements

### Requirement: Authorization scope of hooks and the real-lane entry
Fault hooks SHALL authorize nothing and SHALL be injected only by the e2e core flavour. The real-lane entry SHALL be run only by the lead under C12 `RUN-PLAN.md` and SHALL perform no acceptance, archive, push, pull request or merge. Any uncertain observation SHALL be a failed verdict returned to the lead, never a pass.

#### Scenario: Entry never publishes
- **WHEN** the real-lane entry completes both attempts
- **THEN** no `task.accept` was issued, the repositories hold no archive commit, the local bare remotes received no push of the lane branch, and no pull request command was run


### Requirement: Fault hooks are inert unless injected
Verification and finalize SHALL accept an optional set of test fault hooks: check started, finalize step boundary and archive probe inconclusive. When none are injected, behaviour SHALL be identical to the behaviour without this change, and the core's non-test source SHALL contain none of the e2e failpoint names (INV-SLICE1-004).

#### Scenario: No hooks injected
- **WHEN** verification and finalize run with no fault hooks
- **THEN** every existing verification and finalize test passes unchanged, and no hook call aborts, delays or alters a result

#### Scenario: Default is the shared no-op hook object
- **WHEN** verification settings or finalize options are read without hooks
- **THEN** every read site resolves to the same no-op hook object, whose members never throw, never block and report the archive probe as not inconclusive

#### Scenario: No failpoint names in production source
- **WHEN** the non-test TypeScript source of the core is scanned for `verify.mid_run`, `final.after_archive`, `final.after_push` and `archive.inconclusive`
- **THEN** there are zero matches

### Requirement: Check-started hook
The check-started hook SHALL fire once per check-phase command, after the sandboxed check child process exists and before it completes. It SHALL NOT fire for the prepare command. If the core stops at this point, recovery SHALL re-run verification from scratch on the same bound candidate.

#### Scenario: Hook fires while the check child is alive
- **WHEN** a check command runs in the real sandbox and the hook is injected
- **THEN** at the moment the hook runs the child process exists and the check has not produced its completion marker, and the hook ran exactly once for that command

#### Scenario: Prepare does not fire the hook
- **WHEN** a repository with a prepare command and two check commands is verified
- **THEN** the hook fires exactly twice, once per check command

#### Scenario: Crash while a check runs
- **WHEN** the core stops at the check-started hook and is restarted against the same store
- **THEN** verification re-runs on the same `candidateSha`, no `verification.result` was recorded before the stop, exactly one is recorded after, and its evidence is bound to the same `(candidateSha, headSha, dirtyDigest, targetSha)`

### Requirement: Finalize step boundary hook reaches the finalize driver
The finalize driver SHALL pass the configured step boundary hook to every finalize step. The `after` boundary SHALL run after the step's external operation completed and before its receipt is persisted. After a stop there, recovery SHALL confirm the step by its probe and SHALL NOT repeat it (INV-FINAL-001, INV-FINAL-004).

#### Scenario: Stop after the archive commit
- **WHEN** the core stops at the `after` boundary of the archive step and restarts
- **THEN** the archive commit exists exactly once, the archive probe confirms it, the branch is pushed exactly once and exactly one pull request exists

#### Scenario: Stop after the push
- **WHEN** the core stops at the `after` boundary of the push step and restarts
- **THEN** the push probe confirms the remote ref, the remote received exactly one push for the lane branch, and exactly one pull request is created

#### Scenario: Driver forwards the hook
- **WHEN** an accepted task is finalized by the finalize driver with a recording hook
- **THEN** the hook records `before` and `after` for each of work, archive, target, push and pull request, in that order

### Requirement: Inconclusive archive probe hook
While the archive-probe-inconclusive hook returns true, the archive step's probe SHALL report not confirmed, for both the recovery probe and the in-flight probe. The task SHALL then become `outcome_unknown(archive_unconfirmed)`, keep its worktree and branch, run no cleanup and retry nothing (INV-FINAL-001).

#### Scenario: Recovery probe is inconclusive
- **WHEN** the core stops after the archive commit, restarts with the hook returning true, and recovery probes the archive step
- **THEN** the task is `outcome_unknown` with reason `archive_unconfirmed`, an `unknown_outcome` item is open, the worktree and the local branch still exist, the remote has no push for the branch, and no pull request was created

#### Scenario: Hook off keeps the normal probe
- **WHEN** the same archive commit is probed with the hook returning false
- **THEN** the probe confirms the archive

### Requirement: Supervised real-lane entry is opt-in
The core SHALL provide the supervised real-lane entry named in C12 `RUN-PLAN.md`, with modes `--check` and `--run`, a run ID and a manifest digest. It SHALL refuse, before starting any process, under CI, without the reviewed pins, on a dirty checkout, a reused run ID, unsafe paths, a changed import closure or Codex binary, or absent core wiring.

#### Scenario: Refused in CI
- **WHEN** the entry is invoked with `CI` or `GITHUB_ACTIONS` set, in either mode
- **THEN** it exits non-zero with a refusal reason and starts no process

#### Scenario: Run needs the explicit flag
- **WHEN** `--run` is invoked without `TT_REAL_AGENTS=1`, or `--check` is invoked with it
- **THEN** it exits non-zero with a refusal reason and starts no process

#### Scenario: Wiring absent
- **WHEN** the production core composition does not register dispatch lane opening, cancellation, verification requests and finalize steps
- **THEN** `--check` exits non-zero naming C16 `slice1-closed-loop-e2e` task 1.1 and the C6 serve follow-up as the owners

#### Scenario: Pins and state
- **WHEN** the manifest digest differs from the recomputed import closure, the Codex binary differs from the pinned manifest, the run root already exists or is not canonical, a socket path is 104 bytes or longer, or the checkout has changes
- **THEN** the entry exits non-zero naming the failed gate and leaves no new state

#### Scenario: E2e observations stay outside the production graph
- **WHEN** the supervisor wraps a production builder whose modules have no observation properties
- **THEN** the e2e builder SHALL accept the unchanged graph and obtain fixture and journal observers only from a separate reviewed e2e factory. The import digest SHALL cover that factory and its dependencies. A missing factory SHALL block live startup, and offline checks SHALL never execute it.

#### Scenario: Never in the default suites
- **WHEN** `bun test` or `bun run check` runs
- **THEN** no real agent is started by this entry

### Requirement: Real-lane candidate binding proof
For attempt A the entry SHALL report binding as pass only when `candidateSha`, `headSha`, `dirtyDigest` and `targetSha` are equal across the pinned candidate, the task, the verification request, the result, the evidence record and the evidence file, the candidate and target refs resolve to them, and the evidence file's SHA-256 equals the recorded digest (INV-VERIFY-002).

#### Scenario: All sources agree
- **WHEN** recorded sources hold identical bindings, both checks exited zero and the bundle digest matches
- **THEN** the binding verdict is pass

#### Scenario: One field differs
- **WHEN** any one of the four fields differs in any one source, a ref does not resolve, or the bundle digest differs
- **THEN** the binding verdict is fail and the report names the source and field, without values beyond IDs and digests

### Requirement: Real-lane cancellation proof
For attempt B the entry SHALL report cancellation as pass only when, from the pre-cancel barrier through shutdown, every agent-bound journal delivery is the cancellation interrupt or the lane stop, their receipts exist, host and agent processes have exited, and no sendable effect remains for the attempt.

#### Scenario: Zero later sends
- **WHEN** the recorded deliveries after the barrier are exactly the interrupt and the stop with receipts
- **THEN** the cancellation verdict is pass

#### Scenario: A later send or a gap
- **WHEN** a start, turn, answer, tool response or retry delivery appears after the barrier, a journal offset is missing, ordering is ambiguous, or a receipt is missing
- **THEN** the cancellation verdict is fail

### Requirement: Real-lane restart proof
For attempt A the entry SHALL report restart as pass only when, after it kills only its verified core child and restarts it once, the core has a new PID and boot ID, the lane host and agent keep their PIDs and start identities, the same request is pending, and journal offsets through the head are applied exactly once (INV-DISPATCH-007).

#### Scenario: Same agent and exactly-once replay
- **WHEN** recorded identities match before and after the restart and the applied offsets are consecutive with no duplicate
- **THEN** the restart verdict is pass

#### Scenario: Respawn or duplicate apply
- **WHEN** a host or agent PID or start identity changed, a duplicate start appeared, an offset was applied twice or skipped, or the pending request was lost or completed before the restart
- **THEN** the restart verdict is fail

#### Scenario: Only the verified child is signalled
- **WHEN** the entry kills the core
- **THEN** it signals exactly the child PID it spawned after matching its start identity, never a process group or a process found by name

### Requirement: Critical errors
The following SHALL never happen and SHALL be caught by tests.

#### Scenario: Hook reachable in production
- **WHEN** the production composition runs verification or finalize
- **THEN** no fault hook other than the no-op default is called

#### Scenario: Repeated external step after a hook stop
- **WHEN** any finalize step boundary hook stops the core and recovery runs
- **THEN** no archive commit, push or pull request is applied twice

#### Scenario: Cleanup after an inconclusive archive
- **WHEN** the archive probe is inconclusive
- **THEN** no worktree or branch is removed and nothing is retried automatically (INV-OUTBOX-002)

#### Scenario: Foreign data or credentials read by the entry
- **WHEN** the real-lane entry runs
- **THEN** it opens no file under `~/.codex` or another app's data, prints no environment value, and its report holds only IDs, digests, counts and verdicts

#### Scenario: Uncertain live observation
- **WHEN** any live phase times out, misses its barrier, or cannot prove an observation
- **THEN** the entry stops before the next phase and reports that verdict as fail, never pass
