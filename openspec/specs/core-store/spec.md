# core-store Specification

## Purpose

Durable command processing for the talktalk core: every command commits its receipt, state rows,
audit rows and outbox effects in one SQLite transaction, and every side effect is executed from the
outbox with claim fencing, a send gate, serial ordering and crash rules that never resend an effect
whose outcome is unknown (vision P5).

Invariant ids: INV-STORE-001, INV-STORE-005, INV-STORE-006, INV-STORE-007, INV-OUTBOX-001…004 are
from `docs/architecture/overview.md` §10. New ids introduced here (registered by a C0 follow-up):
INV-STORE-008 audit immutability and gapless sequence; INV-STORE-009 refuse-to-open on integrity,
checksum or schema-version failure; INV-STORE-010 reused `commandId` with a different payload is
rejected; INV-STORE-011 durable timers fire at most once per timer id and survive restart;
INV-OUTBOX-005 serial-key exclusivity and order; INV-OUTBOX-006 ambiguous and timed-out results
follow class rules and late results never change state; INV-OUTBOX-007 an effect type without a
declared class is executed as `once`.

## Requirements

### Requirement: Injected kernel ports
Core code SHALL obtain wall time, monotonic time, timers, randomness and ids only through injected
Clock, Scheduler, Random and IdGen ports. Deterministic fakes of each port SHALL exist so that any
test controls time and ids completely.

#### Scenario: Time advances only when the test advances it
- **GIVEN** a store and outbox built with the fake Clock and fake Scheduler
- **WHEN** a durable timer is armed for 30 s and the test advances the fake clock by 29 s
- **THEN** the timer has not fired
- **AND WHEN** the test advances the clock by 1 s more
- **THEN** the timer fires exactly once

#### Scenario: Ids are reproducible
- **WHEN** the same command sequence runs twice with the same IdGen seed
- **THEN** every generated id, audit row and outbox row is identical in both runs

### Requirement: Seeded interleaving scheduler
The kernel SHALL provide a deterministic scheduler that, given a seed, chooses the order in which
ready asynchronous steps run, so that model-based tests can explore interleavings of commands,
effect executions, results and restarts. A failing run SHALL report its seed, and re-running with
that seed SHALL reproduce the same order.

#### Scenario: A failing interleaving is reproducible
- **GIVEN** a model-based test that fails for seed S
- **WHEN** the test is re-run with seed S
- **THEN** the same sequence of steps executes and the same assertion fails

### Requirement: Single writer with full durability
The store SHALL write through exactly one connection in WAL mode, start every write transaction
with `BEGIN IMMEDIATE`, and configure durability so that a committed transaction survives a power
loss (`synchronous = FULL`, `fullfsync = ON`, `checkpoint_fullfsync = ON` on macOS).

#### Scenario: Pragmas are verified at open
- **WHEN** the store opens a database file
- **THEN** reading back `journal_mode`, `synchronous`, `fullfsync` and `checkpoint_fullfsync` returns `wal`, FULL, on and on, otherwise the store refuses to open with a typed error

#### Scenario: A second writer is refused
- **GIVEN** a running store that holds the writer role for a database file
- **WHEN** a second store instance tries to open the same file for writing
- **THEN** the second open fails with a typed `store_locked` error and the first store is unaffected

### Requirement: Integrity check before use
The store SHALL run an integrity check every time it opens a database and SHALL refuse to serve
commands if the check fails. It SHALL never delete, recreate or repair the file by itself.

#### Scenario: Corrupt database stops the core
- **GIVEN** a database file whose pages have been corrupted
- **WHEN** the store opens it
- **THEN** opening fails with a typed `store_corrupt` error naming the file, no command is accepted, and the file's bytes are unchanged

### Requirement: Namespaced forward-only migrations
Each module SHALL register its own ordered list of migrations under a namespace. The store SHALL
apply pending migrations in order, record namespace, version and checksum of each, copy the
database file to a backup before the first pending migration, and never apply a migration backwards.

#### Scenario: Pending migrations apply once, in order
- **GIVEN** namespace `dispatch` with migrations 1 and 2, of which 1 is applied
- **WHEN** the store opens
- **THEN** a backup copy of the file exists, migration 2 is applied in its own transaction, and the recorded versions are 1 and 2 with their checksums

#### Scenario: Edited migration is refused
- **GIVEN** an applied migration whose source checksum no longer matches the recorded checksum
- **WHEN** the store opens
- **THEN** opening fails with a typed `migration_checksum_mismatch` error and no migration runs (INV-STORE-009)

#### Scenario: Database newer than the binary is refused
- **GIVEN** a database recording a namespace version higher than the binary knows
- **WHEN** the store opens
- **THEN** opening fails with a typed `schema_too_new` error and nothing is written (INV-STORE-009)

#### Scenario: Migration from every released schema preserves rows
- **GIVEN** a fixture database for each released schema version
- **WHEN** each fixture is migrated to the current schema
- **THEN** every row present before migration is present afterwards with equal content in its migrated form (INV-STORE-007)

#### Scenario: Failed migration leaves the previous schema
- **GIVEN** a pending migration that fails on its third statement
- **WHEN** the store opens
- **THEN** the migration's transaction rolls back, the recorded version is unchanged, and opening fails with a typed `migration_failed` error

### Requirement: One transaction per command
For every command the store SHALL write the receipt, all state-row changes, all audit rows and all
outbox rows in one transaction; either all of them commit or none do (INV-STORE-001).

#### Scenario: Fault injected at every statement
- **GIVEN** a command whose handler changes two state rows and enqueues two effects
- **WHEN** a fault is injected after each statement of the commit in turn (receipt insert, each state update, each audit insert, each outbox insert, and before `COMMIT`)
- **THEN** after each fault the database contains no receipt, no state change, no audit row and no outbox row from that command

#### Scenario: Real process crash mid-commit
- **GIVEN** a child core process configured to kill itself with SIGKILL after statement N of a commit
- **WHEN** the database is reopened by a new process
- **THEN** none of that command's rows exist, for every N from 1 to the last statement

### Requirement: Command receipts
Every command SHALL carry a `commandId`. The store SHALL record a receipt with the command's payload
digest, its result and its receipt `{seq, at}`. A command whose `commandId` already has a receipt
SHALL return the recorded result and receipt without running its handler; a reused `commandId` with a
different payload digest SHALL be rejected (INV-STORE-010).

#### Scenario: Duplicate command returns the original result
- **GIVEN** command C with id K committed and produced result R with receipt `{seq: S, at: T}`
- **WHEN** C is submitted again with id K and the same payload, after other commands advanced the audit sequence
- **THEN** the handler is not invoked, no row changes, no effect is enqueued, and R is returned with `duplicate: true` and receipt `{seq: S, at: T}`

#### Scenario: Rejections are receipted too
- **GIVEN** command C with id K was rejected by its handler with error E and receipt `{seq: S, at: T}`
- **WHEN** C is resubmitted with id K
- **THEN** E is returned again with receipt `{seq: S, at: T}` and the handler is not invoked

#### Scenario: Reused command id with a different payload
- **GIVEN** a receipt for id K with payload digest D1
- **WHEN** a command with id K and payload digest D2 ≠ D1 is submitted
- **THEN** it is rejected with a typed `command_id_conflict` error without a receipt, and an audit row records the conflict

### Requirement: Version compare-and-set on state rows
Every state row SHALL carry `state`, `since`, optional `reason`, `asOf` and `version`. Every update
SHALL be conditional on the version the handler read; `version` SHALL increase by one per change.
A version mismatch SHALL abort the whole transaction.

#### Scenario: Stale expected version aborts the command
- **GIVEN** a task row at version 7
- **WHEN** a command's handler emits an update expecting version 6
- **THEN** the transaction rolls back, the command is rejected with a typed `stale_version` error that is receipted, and the row stays at version 7

#### Scenario: Version and timestamps advance on change
- **WHEN** a command changes a row's state
- **THEN** its version is the previous version + 1, `since` is the commit's clock time, and `asOf` equals the commit time

### Requirement: Append-only audit log
Each committed transition SHALL produce one audit row with sequence number, time, `commandId`,
actor, entity, id, from, to, reason, decider and refs. Sequence numbers SHALL be gapless and
strictly increasing in commit order. Audit rows SHALL never be updated or deleted (INV-STORE-008).

#### Scenario: Update and delete are refused by the database
- **WHEN** any code path issues `UPDATE` or `DELETE` on the audit table
- **THEN** the statement fails inside the database and the transaction rolls back

#### Scenario: Sequence stays gapless across rollbacks
- **GIVEN** committed audit rows with sequence 1…10 and a command that rolls back after inserting audit row 11
- **WHEN** the next command commits one audit row
- **THEN** that row has sequence 11

#### Scenario: Decider is mandatory
- **WHEN** a handler emits a transition without a decider (rule id, `owner`, or code path)
- **THEN** the commit is rejected with a typed `missing_decider` error and nothing is written

### Requirement: Publish and execute only after commit
Changed rows SHALL be published to subscribers, and outbox workers woken, only after the
transaction commits. Nothing from a rolled-back transaction SHALL be published or executed
(INV-STORE-005, INV-OUTBOX-001).

#### Scenario: Rolled-back command is invisible
- **GIVEN** a subscriber to the task topic and an outbox worker
- **WHEN** a command changes a task row, enqueues an effect, and then fails before `COMMIT`
- **THEN** the subscriber receives no change and the effect executor is never invoked

#### Scenario: Committed command is published in sequence order
- **WHEN** a command commits audit rows with sequence 21 and 22
- **THEN** the subscriber receives the changed rows tagged 21 then 22, after the commit returned

### Requirement: Outbox claim with compare-and-set and claim epoch
A worker SHALL claim an outbox row only by moving it from `pending` to `claimed` with a
compare-and-set that increments `claimEpoch` and sets a lease. At most one claim SHALL succeed per
row and epoch (INV-OUTBOX-003). Moving a row to `in_flight` SHALL be conditional on `status =
claimed` and the claimer's epoch.

#### Scenario: Two workers race for one row
- **GIVEN** one `pending` row
- **WHEN** two workers attempt to claim it in the same scheduler step
- **THEN** exactly one claim succeeds with epoch E+1 and the other observes no row

#### Scenario: Expired claim cannot go in flight
- **GIVEN** worker A claimed a row with epoch 1, the lease expired, and worker B re-claimed it with epoch 2
- **WHEN** worker A tries to mark the row `in_flight` with epoch 1
- **THEN** the update matches no row, worker A does not execute the effect, and an audit row records the stale attempt

### Requirement: Stale effect results are rejected
Every effect result SHALL be submitted as a command carrying `(outboxId, claimEpoch)`. A result
whose epoch differs from the row's current epoch, or whose row is no longer `in_flight`, SHALL be
rejected and audited, and SHALL NOT change any state.

#### Scenario: Late result from an earlier claim
- **GIVEN** a row now `in_flight` under epoch 3
- **WHEN** an `effect.completed` result arrives with epoch 2
- **THEN** it is rejected with `stale_claim_epoch`, an audit row records it, and the row and every domain row are unchanged

### Requirement: Send gate re-checks preconditions
Each outbox row SHALL record the preconditions it was decided against as typed entries registered
by owning modules. The transaction that moves a row to `in_flight` SHALL re-evaluate them; on any
mismatch, or an unregistered precondition kind, the row SHALL become `superseded` and the executor
SHALL NOT be invoked (INV-OUTBOX-004).

#### Scenario: Precondition changed after enqueue
- **GIVEN** an effect enqueued with precondition `attempt.current(attempt 1, generation 1)` and the attempt then superseded by generation 2
- **WHEN** a worker claims the row and tries to mark it `in_flight`
- **THEN** the row becomes `superseded` with reason `precondition_failed`, the audit row names the failed precondition, and the executor call count is 0

#### Scenario: Unregistered precondition kind fails closed
- **GIVEN** an effect with a precondition of a kind no module registered
- **WHEN** a worker tries to mark it `in_flight`
- **THEN** the row becomes `superseded` with reason `precondition_unknown_kind` and nothing is sent

#### Scenario: Change after in_flight does not retract the send
- **GIVEN** a row committed as `in_flight`
- **WHEN** a later command changes one of its preconditions
- **THEN** the executor's eventual result is still accepted under its epoch, and the owning module receives the result to decide what it means

### Requirement: Serial keys
Rows with the same serial key SHALL run strictly one at a time in creation order: a row SHALL NOT be
claimed while an earlier row with the same key is `pending`, `claimed` or `in_flight`. Terminal
states (`done`, `failed`, `unknown`, `superseded`) release the key (INV-OUTBOX-005).

#### Scenario: Second effect waits for the first
- **GIVEN** rows R1 and R2 with serial key `attempt:A`, R1 created first and `in_flight`
- **WHEN** a worker looks for claimable rows
- **THEN** R2 is not claimable until R1 reaches a terminal state

#### Scenario: Rows with different keys run independently
- **GIVEN** R1 `in_flight` on key `attempt:A` and R3 `pending` on key `attempt:B`
- **WHEN** a worker looks for claimable rows
- **THEN** R3 is claimable

### Requirement: Supersede by serial key in the same transaction
The commit API SHALL let a handler supersede, in its own transaction, every row of a serial key that
is `pending` or `claimed`, with a reason. Rows already `in_flight` SHALL be left to finish or to
resolve by their class rules. Effects enqueued in the same transaction after the supersede SHALL
remain `pending`.

#### Scenario: Cancel supersedes queued sends and queues the interrupt last
- **GIVEN** key `attempt:A` with R1 `in_flight`, R2 `claimed`, R3 `pending`
- **WHEN** a cancel command supersedes key `attempt:A` and enqueues an interrupt effect R4 on the same key in one transaction
- **THEN** R2 and R3 are `superseded` with reason `cancelled`, R1 is untouched, R4 is `pending`, and R4 becomes claimable only after R1 is terminal

#### Scenario: Claimed row superseded before it went in flight
- **GIVEN** worker W claimed R2 with epoch 1 and the cancel above committed
- **WHEN** W tries to mark R2 `in_flight`
- **THEN** the compare-and-set fails because R2 is `superseded`, and W does not execute it

### Requirement: Effect classes are declared per effect type
Each effect type SHALL be registered with exactly one class: `idempotent`, `probeable` (with a
read-only probe) or `once`. An effect type enqueued without a registered class SHALL be executed
and recovered as `once` (INV-OUTBOX-007).

#### Scenario: Undeclared class is treated as once
- **GIVEN** effect type `x.unregistered` with no class registration
- **WHEN** a row of that type is `in_flight` and the core restarts
- **THEN** the row becomes `unknown`, not `pending`

### Requirement: Result kinds and ambiguous outcomes
An executor SHALL report `completed`, `failed` (definitive: the external effect did not happen) or
`ambiguous` (it may have happened). `ambiguous` SHALL be handled like a crash with the row
`in_flight`: `idempotent` re-runs, `probeable` runs its probe, `once` becomes `unknown`
(INV-OUTBOX-006).

#### Scenario: Ambiguous push is probed
- **GIVEN** a `probeable` push effect whose executor reports `ambiguous` (network timeout)
- **WHEN** the result is committed
- **THEN** the probe runs; if it confirms the remote ref equals the expected SHA the row is `done`, otherwise `unknown`

#### Scenario: Ambiguous agent send becomes unknown
- **GIVEN** a `once` effect whose executor reports `ambiguous`
- **WHEN** the result is committed
- **THEN** the row is `unknown`, the owning module's unknown handler runs in the same transaction, and the row is never claimable again

### Requirement: Executor deadlines
Each effect type SHALL declare an execution deadline. An `in_flight` row whose executor exceeds it
SHALL be treated as `ambiguous` and its claim epoch incremented. A result arriving later under the
old epoch SHALL NOT change state; it SHALL be attached to the row as evidence for the owner.

#### Scenario: Late completion after timeout
- **GIVEN** a `once` row that timed out and became `unknown` with epoch raised from 1 to 2
- **WHEN** the executor later reports `completed` with epoch 1
- **THEN** the row stays `unknown`, the late result is stored as evidence on the row, and an audit row records it

### Requirement: Unknown outcomes are never resent automatically
A row in `unknown` SHALL never return to `pending` or `claimed`. It SHALL leave `unknown` only by an
owner command (`effect.resolve` with `done` or `failed`) or by a registered resolver presenting a
confirmed fact, each recorded with its decider (INV-OUTBOX-002).

#### Scenario: Probe saying "not done" does not re-arm
- **GIVEN** an `unknown` row of a `probeable` type whose probe now reports `not_confirmed`
- **WHEN** recovery or any worker evaluates it
- **THEN** the row stays `unknown` and no executor is invoked (overview §12.1 Q8)

#### Scenario: Confirmed fact resolves unknown
- **GIVEN** an `unknown` `once` row for an approval answer
- **WHEN** the registered resolver presents the agent's acknowledgement for that request as a confirmed fact
- **THEN** the row becomes `done` with decider `resolver:<id>` and the fact's ref in the audit row

#### Scenario: Owner resolves unknown
- **WHEN** the owner submits `effect.resolve(failed)` for an `unknown` row
- **THEN** the row becomes `failed` with decider `owner`, and no executor is invoked

#### Scenario: Only the owner actor may resolve
- **WHEN** an `effect.resolve` command arrives with an actor other than the owner
- **THEN** it is rejected with `not_permitted` and audited

### Requirement: Bounded retry for idempotent effects only
An `idempotent` effect type MAY declare a retry policy with a maximum attempt count and backoff
driven by the Scheduler. `probeable` and `once` effects SHALL never be retried after a `failed`
result. A probe that errors MAY be retried up to its declared bound; when the bound is reached the
row becomes `unknown`.

#### Scenario: Idempotent retry stops at its bound
- **GIVEN** an idempotent effect with a maximum of 3 attempts whose executor fails every time
- **WHEN** the fake clock advances past each backoff
- **THEN** the executor runs exactly 3 times and the row ends `failed`

#### Scenario: Probe errors exhaust into unknown
- **GIVEN** a probeable row whose probe returns `probe_error` and a probe bound of 3
- **WHEN** the probe has errored 3 times
- **THEN** the row is `unknown` and the effect itself was never re-executed

### Requirement: Durable timers
Timers SHALL be persisted with id, subject and due time, fire through a `timer.fired` command keyed
by timer id, fire at most once per id, survive restarts, and fire once immediately after restart
when their due time has passed. A disarmed timer SHALL never fire (INV-STORE-011).

#### Scenario: Timer due during downtime fires once at start
- **GIVEN** a timer due at 10:00 and the core stopped from 09:59 to 10:05
- **WHEN** the core restarts
- **THEN** `timer.fired` for that id commits exactly once

#### Scenario: Disarmed timer stays silent
- **GIVEN** a timer disarmed in the same transaction that resolved its subject
- **WHEN** its due time passes
- **THEN** no `timer.fired` command is produced

### Requirement: Named database leases
The store SHALL provide named leases (holder, epoch, expiry) acquired and released inside commands,
with the same epoch fencing as outbox claims. Recovery SHALL expire every lease held by a previous
process.

#### Scenario: Lease from a previous process is expired at start
- **GIVEN** lease `final:<common-dir>` held by the previous boot
- **WHEN** recovery runs
- **THEN** the lease is released, its epoch is raised, and an operation presenting the old epoch is rejected

### Requirement: SQLITE_BUSY is absorbed by the store
The store SHALL retry a transaction that fails with `SQLITE_BUSY` with bounded backoff, so that each
command commits exactly once or fails with a typed error; callers never see `SQLITE_BUSY`
(INV-STORE-006).

#### Scenario: Forced busy commits exactly once
- **GIVEN** a test hook that makes the first two `BEGIN IMMEDIATE` attempts return `SQLITE_BUSY`
- **WHEN** a command is committed
- **THEN** exactly one receipt, one set of state rows, audit rows and outbox rows exist, and the caller receives the normal result

### Requirement: Commit failure enters read-only mode
When a commit fails for a reason other than a rejected command or `SQLITE_BUSY` (disk full, I/O
error), the store SHALL return a typed `store_unavailable` error, publish a store health state of
`read_only`, stop claiming outbox rows, and keep serving reads.

#### Scenario: Disk full
- **GIVEN** a test hook that makes the next write fail with `SQLITE_FULL`
- **WHEN** a command is committed
- **THEN** the caller gets `store_unavailable`, health becomes `read_only`, no outbox row is claimed afterwards, and snapshot reads still succeed

### Requirement: Snapshot and change stream
The store SHALL serve a snapshot of requested topics from one read transaction together with the
highest committed audit sequence at that read, never including deleted rows, and SHALL publish each
committed change with its sequence, after commit and in sequence order across commands (also after
busy retries and nested commits), so that a client applying the snapshot and then live changes above
that sequence misses nothing and duplicates nothing.

#### Scenario: Snapshot taken between commits
- **GIVEN** commits with sequences up to 40 and a commit with sequence 41 in progress
- **WHEN** a snapshot is taken
- **THEN** it contains the effects of sequences ≤ 40 only and reports `seq = 40`, and the change tagged 41 is published after it

#### Scenario: Busy retry does not reorder publication
- **GIVEN** command A's first `BEGIN` is busy and command B starts right after A's retried transaction committed
- **WHEN** both commit (A with sequence 2, B with sequence 3)
- **THEN** every subscriber receives sequence 2 before 3, and a protocol client store fed those changes holds both rows

#### Scenario: A subscriber that commits does not overtake the change it is handling
- **GIVEN** two subscribers, the first of which commits a new command while handling sequence 2
- **WHEN** that nested command commits with sequence 3
- **THEN** the second subscriber receives sequence 2 before 3

#### Scenario: Deleted row leaves the snapshot and the stream says so
- **GIVEN** a subscriber to `tasks` and task T at version 3
- **WHEN** a command deletes T expecting version 3 with audit sequence 50
- **THEN** the subscriber receives `{kind: "deleted", seq: 50, topic: "tasks", entity: "task", id: T, version: 3}` and a later snapshot of `tasks` does not contain T

### Requirement: Restart recovery
At start the store SHALL, in order: open and check integrity, migrate, expire every outbox claim and
lease from the previous process, apply class rules to every `in_flight` row, re-arm durable timers,
and then invoke registered module recovery hooks in their declared order. Recovery SHALL run under
one boot id and be idempotent if interrupted.

#### Scenario: Recovery interrupted and run again
- **GIVEN** recovery crashed after expiring claims but before re-arming timers
- **WHEN** the core starts again
- **THEN** recovery completes with the same end state as an uninterrupted run, and no effect was executed twice

### Requirement: Crash matrix
For every crash point listed in `docs/architecture/overview.md` §8.1 the store SHALL reach the
listed end state on restart. Each scenario below SHALL be an automated test using a real database
file and a simulated or real process crash.

#### Scenario: Crash before COMMIT
- **WHEN** the core crashes before a command's `COMMIT` and the client resends the same `commandId` after restart
- **THEN** the command is processed exactly once

#### Scenario: Crash after COMMIT, before publish
- **WHEN** the core crashes after `COMMIT` and before publishing
- **THEN** after restart a client's fresh snapshot contains the committed rows

#### Scenario: Crash with a pending row
- **WHEN** the core crashes while an outbox row is `pending`
- **THEN** after restart a worker claims it with a new epoch and executes it once

#### Scenario: Crash with a claimed row not yet in flight
- **WHEN** the core crashes while a row is `claimed`
- **THEN** after restart the row is `pending` again with its epoch raised, and a result carrying the old epoch is rejected

#### Scenario: Crash with an idempotent row in flight
- **WHEN** the core crashes while an `idempotent` row is `in_flight`
- **THEN** after restart it is re-run with the same dedupe key

#### Scenario: Crash with a probeable row in flight
- **WHEN** the core crashes while a `probeable` row is `in_flight`
- **THEN** after restart its probe runs; confirmed means `done`, anything else means `unknown`, and the effect itself is not re-executed

#### Scenario: Crash with a once row in flight
- **WHEN** the core crashes while a `once` row is `in_flight`
- **THEN** after restart the row is `unknown`, the owning module's unknown handler has run in the recovery transaction, and the executor was not invoked again

#### Scenario: Crash after the external effect, before its result committed
- **WHEN** an executor completed the external effect and the core crashed before `effect.completed` committed
- **THEN** after restart the row is handled exactly as an `in_flight` row of its class

#### Scenario: Seeded random crash runs
- **WHEN** at least 1,000 seeded runs crash the core at a random step of a random command/effect sequence and restart it
- **THEN** in every run no `once` effect is executed more than once, no committed `pending` effect is lost, and every `once` row that was `in_flight` at a crash ends `unknown` or resolved by a confirmed fact or the owner

### Requirement: Secrets are refused at persistence
Before inserting audit rows, outbox payloads, receipts or state rows, the store SHALL run every
registered persist filter; a filter match SHALL abort the transaction with a typed
`secret_in_payload` error naming the field, never the value (INV-CRED-001, owned by C3).

#### Scenario: Payload containing a registered secret value
- **GIVEN** a persist filter registered with the exact value of an injected secret
- **WHEN** a handler enqueues an outbox row whose payload contains that value
- **THEN** the transaction aborts, nothing is written, and the error and its audit row name the field but not the value

### Requirement: Automatic decisions and their authorization scope
The store's automatic decisions SHALL be limited to: re-running `idempotent` effects within their
declared retry policy, running read-only probes, expiring leases of a previous process, superseding
rows whose preconditions fail, and marking rows `unknown`. Each SHALL leave an audit row naming a
code-path decider. Anything not decidable by these rules SHALL become `unknown` for the owner.

#### Scenario: Uncertain outcome goes to the owner
- **GIVEN** an effect whose outcome cannot be established by its class rules or probe
- **WHEN** the store finishes processing it
- **THEN** the row is `unknown`, the owning module is notified to raise an owner-facing item, and no automatic re-execution is scheduled

### Requirement: Critical errors
The conditions in the scenarios below SHALL never happen. Each SHALL be covered by at least one
automated test, named with its invariant id, that fails if it happens.

#### Scenario: Atomicity and ordering failures are caught
- **WHEN** the suite runs
- **THEN** tests fail on any partial commit (INV-STORE-001), any effect executed before or without its commit (INV-OUTBOX-001), and any change from a rolled-back transaction published (INV-STORE-005)

#### Scenario: Duplicate-execution failures are caught
- **WHEN** the suite runs
- **THEN** tests fail on any `once` effect executed twice, any `unknown` row returning to `pending` (INV-OUTBOX-002), any undeclared effect class recovered as anything but `once` (INV-OUTBOX-007), and any duplicate `commandId` processed twice or reused with a different payload (INV-STORE-010)

#### Scenario: Fencing failures are caught
- **WHEN** the suite runs
- **THEN** tests fail on two live claims of one row or a stale-epoch result changing state (INV-OUTBOX-003), an effect executed after its preconditions changed (INV-OUTBOX-004), two rows of one serial key active at once or out of order (INV-OUTBOX-005), and a late or ambiguous result handled outside its class rule (INV-OUTBOX-006)

#### Scenario: Integrity and honesty failures are caught
- **WHEN** the suite runs
- **THEN** tests fail on an audit row changed, deleted or skipped (INV-STORE-008); a database opened after a failed integrity, checksum or schema check, or repaired or deleted automatically (INV-STORE-009); a secret value persisted (INV-CRED-001); and a commit failure not surfaced as a typed error with read-only mode

### Requirement: Acceptance metrics
The change SHALL be accepted only when every count below holds on the test suite. Targets are counts
and rates, never time (AGENTS.md R7). A metrics command SHALL print each count with its target and
exit non-zero when any target is missed.

#### Scenario: Atomicity metric
- **WHEN** fault injection runs after every statement of every command type under test
- **THEN** partial commits = 0

#### Scenario: Once-effect metric
- **WHEN** at least 1,000 seeded crash-and-restart runs complete
- **THEN** `once` re-executions = 0 and lost `pending` effects = 0

#### Scenario: Claim fencing metric
- **WHEN** at least 10,000 generated claim, lease-expiry and result sequences run
- **THEN** double claims = 0 and accepted stale-epoch results = 0

#### Scenario: Send gate metric
- **WHEN** generated sequences change a precondition between enqueue and `in_flight`
- **THEN** 100% of those rows are `superseded` and executor calls for them = 0

#### Scenario: Busy and migration metrics
- **WHEN** at least 1,000 forced-busy commits and every released schema fixture run
- **THEN** 100% of commits happen exactly once and 100% of fixture rows are preserved

### Requirement: Receipt sequence and time
Every receipted outcome SHALL carry `receipt: {seq, at}`: `seq` is the highest audit sequence at the
end of the command's transaction, so every change of the command has a sequence ≤ `seq`, and `at` is
the commit time. Refusals that are not receipted SHALL carry no receipt.

#### Scenario: Receipt sequence covers the command's changes
- **GIVEN** the audit sequence is at 20
- **WHEN** a command commits two state-row changes (audit rows 21 and 22)
- **THEN** its outcome carries receipt `{seq: 22, at: <commit time>}`, and both change events have `seq ≤ 22`

### Requirement: Change events
Each change event SHALL carry its audit `seq`, its topic, the row image read inside its own
transaction, and the fields of the change identity `(seq, entity, id, version, op)`. Kinds: `row`
(state row inserted or updated, with `op`), `record` (record inserted or updated, with `op`),
`deleted` (tombstone: entity or record kind, id, the deleted row's last version) and `outbox`.

#### Scenario: Update event carries its identity
- **WHEN** a command updates task T from version 1 to 2 with audit sequence 7
- **THEN** the subscriber receives `{kind: "row", op: "update", seq: 7, topic: "tasks"}` whose row has version 2 and the state committed at sequence 7

### Requirement: Committed view
Calling `subscribe(topics)` and `snapshot(topics)` in one synchronous turn and dropping events with
`seq ≤ snapshot.seq` SHALL give a committed view: no committed change falls between the snapshot and
the subscription, and none is delivered twice.

#### Scenario: Committed view opened while a commit is being delivered
- **GIVEN** a subscriber handling the change events of a committed command
- **WHEN** it subscribes and takes a snapshot in one synchronous turn, then more commands commit
- **THEN** that command's events reaching the new listener have `seq ≤ snapshot.seq` and are dropped by the filter, every later event has `seq > snapshot.seq`, and snapshot plus filtered events equal the final state

### Requirement: State-row deletion
A decision SHALL be able to delete a state row with `{op: "delete", entity, id, expectedVersion,
decider}`: conditional on the version read (`stale_version`, receipted), `not_found` for a missing
row, one audit row with `from` = the last state, `to` = null and refs `{op: "delete", version}`, and a
`deleted` tombstone after commit.

#### Scenario: Stale delete is refused
- **GIVEN** task T at version 4
- **WHEN** a command deletes T expecting version 3
- **THEN** the command is rejected with a receipted `stale_version` error and T is unchanged

#### Scenario: Delete is audited
- **WHEN** a command deletes task T in state `running` at version 2
- **THEN** T's audit trail ends with a row `{from: "running", to: null, refs: {op: "delete", version: 2}}` naming the decider

### Requirement: Version fence across incarnations
Versions of a key SHALL increase monotonically across deletes: a state row or record inserted again
after a delete SHALL get the deleted incarnation's last version + 1, so an `expectedVersion` read
from an earlier incarnation never matches the new one.

#### Scenario: Stale delete after re-insert
- **GIVEN** record (or task) K inserted at version 1 and deleted
- **WHEN** K is inserted again and a delayed command deletes K expecting version 1
- **THEN** the new K has version 2 and the delayed delete is rejected with `stale_version`

### Requirement: Deletion safety
A transaction that deletes a state row or record SHALL be refused (nothing written) if its final
state, after every observer round, has an armed timer, held lease or `pending`/`claimed` effect
whose subject or name refers to the deleted row (`<id>` or `<entity>:<id>`). The refusal SHALL be
`conflict` naming the dependents, or `observer_failed` naming an observer at fault.

#### Scenario: Delete with active dependents is refused
- **GIVEN** task T with an armed timer whose subject is T, a held lease `task:T` and a pending effect whose subject is T
- **WHEN** a command deletes T
- **THEN** it is refused with `conflict` listing the timer, the lease and the effect, and T still exists

#### Scenario: Delete together with cleanup succeeds
- **GIVEN** the same task and dependents
- **WHEN** one write set deletes T, disarms the timer, releases the lease and supersedes the effect's serial key
- **THEN** the command commits, T is gone and the effect is `superseded`

#### Scenario: Records are protected the same way
- **WHEN** a command deletes record `attention.item/I` while a timer with subject `attention.item:I` is armed
- **THEN** it is refused with `conflict` naming the timer

#### Scenario: Dependents created in the same transaction count
- **WHEN** one write set deletes task T and arms a timer on T, acquires lease `task:T`, enqueues an effect for T, or disarms and then re-arms T's timer
- **THEN** it is refused with `conflict` and T still exists

#### Scenario: An observer's dependent is attributed to it
- **GIVEN** an observer that arms a timer on every row it sees deleted
- **WHEN** a command deletes task T
- **THEN** the commit aborts with `observer_failed` naming the observer (cause `conflict`) and T still exists

#### Scenario: A timer may delete its own subject
- **GIVEN** an armed timer on task T whose handler deletes T
- **WHEN** the timer fires
- **THEN** T is gone and the timer is `fired`

### Requirement: Module record kinds
A module SHALL be able to register a record kind `{kind: "<namespace>.<name>", table, topic?}` whose
namespace is one of its registered migration namespaces and whose table it creates with
`recordTableSql(table)`. A protocol entity name SHALL never be accepted as a record kind, and a record
kind SHALL never be accepted where a protocol entity is required. Records of a kind without a topic
SHALL never appear in a snapshot or on the change stream.

#### Scenario: Invalid record kinds are refused at registration
- **WHEN** a module registers record kind `task`, `attention_item` (no namespace) or `other.item` whose namespace it has not registered
- **THEN** registration throws and names the rule

#### Scenario: Record kind without a topic stays private
- **GIVEN** record kind `transport.helper` registered without a topic
- **WHEN** a command inserts a record of it
- **THEN** no subscriber of any topic receives it and no snapshot contains it

### Requirement: Record writes
Record writes (`insert`, `update` with `expectedVersion`, `delete` with `expectedVersion`) SHALL be
applied in the same transaction as the rest of the decision, with version compare-and-set, one audit
row per op naming the decider, the same persist filters as every other write, and publication on the
kind's topic after commit. A `(kind, id)` SHALL change at most once per transaction.

#### Scenario: Record written atomically with a state change
- **GIVEN** record kind `attention.item` on topic `attention`
- **WHEN** a command moves task T to `blocked` and inserts record `attention.item/I` in the same decision, and a fault is injected before `COMMIT`
- **THEN** neither T's change nor I exists; without the fault both commit, each has an audit row, and a subscriber to `attention` receives `{kind: "record", op: "insert"}` for I

#### Scenario: Record version compare-and-set
- **GIVEN** record I at version 2
- **WHEN** a command updates I expecting version 1
- **THEN** it is rejected with a receipted `stale_version` error and I stays at version 2

#### Scenario: Secret in a record is refused
- **GIVEN** a persist filter registered with the exact value of an injected secret
- **WHEN** a command inserts a record whose fields contain that value
- **THEN** the command is refused with `secret_in_payload` naming the field path, and no record, state row or outbox row is written

### Requirement: Transition observers
For every state-row transition in any store transaction — insert (`from: null`), delete (`to: null`),
or update that changes `state` or `reason` — the store SHALL call every registered observer with a
read context of the transaction and `{entity, id, from, to, fromReason, reason, version, decider}`,
and SHALL validate, persist-filter, apply and audit the writes it returns in the same transaction.
Observer writes and effects pass the same checks and send gate as a command's (INV-STORE-012).

#### Scenario: Observer writes commit with the transition
- **GIVEN** an observer that inserts record `attention.item/<taskId>` when a task enters `blocked`
- **WHEN** a command moves task T to `blocked`
- **THEN** the record exists after the commit, its audit row has a higher sequence than T's, and the receipt `seq` covers both

#### Scenario: Field-only update is not a transition
- **WHEN** a command updates only a task's fields
- **THEN** no observer is called

### Requirement: Observer failure and bounds
Observer writes' transitions SHALL go to observers in the next round, at most three rounds. A
throwing observer, writes that are refused, secret-bearing or fail when applied, a row, record or
lease written twice in the transaction, or transitions left after round three SHALL abort the
transaction with `observer_failed` naming the observer; nothing is written, receipted or published.
Recovery SHALL still complete.

#### Scenario: Throwing observer aborts the commit
- **GIVEN** an observer that throws on every transition
- **WHEN** a command moves task T to `running`
- **THEN** the outcome is `observer_failed` naming the observer, T is unchanged, no receipt exists, and no subscriber receives anything

#### Scenario: Observer composition does not depend on registration order
- **GIVEN** a pending effect on serial key K, an observer that enqueues a replacement on K and another that supersedes K, both reacting to the same transition
- **WHEN** a command makes that transition, with the observers registered in either order
- **THEN** the old effect is `superseded` and the replacement is `pending`

#### Scenario: Conflicting lease acquires are refused
- **GIVEN** two observers that both acquire lease `lane:1` for a transition, and the lease is free
- **WHEN** a command makes that transition
- **THEN** the commit aborts with `observer_failed` naming the second observer and the lease stays free

#### Scenario: Observer loop is bounded
- **GIVEN** an observer that inserts a new task row for every transition it sees
- **WHEN** a command inserts one task
- **THEN** after three observer rounds the commit aborts with `observer_failed` (cause `observer_depth`) and nothing is written

#### Scenario: Observer failure does not stop recovery
- **GIVEN** an `in_flight` once effect whose `onUnknown` hook moves a task, and an observer that throws on that transition
- **WHEN** recovery runs
- **THEN** the row becomes `unknown` without its hook, the refusal is audited with code `observer_failed`, an unattended marker is recorded, and recovery completes

#### Scenario: A deletion-safety refusal does not stop recovery
- **GIVEN** an `in_flight` once effect whose `onUnknown` hook deletes task T and arms a timer on T
- **WHEN** recovery runs
- **THEN** the row becomes `unknown` without its hook, the refusal is audited with code `conflict`, an unattended marker with code `conflict` is recorded, T still exists, and recovery completes

### Requirement: Critical errors of the store extensions
The conditions below SHALL never happen and SHALL each be caught by at least one automated test.

#### Scenario: Extension failures are caught
- **WHEN** the suite runs
- **THEN** tests fail on: a transition committed without its observers' writes or observer writes committed without the transition (INV-STORE-012); a record or observer write persisted with a secret (INV-CRED-001); a duplicate command returning a different receipt `seq` or `at`; a deleted row present in a later snapshot or deleted without a tombstone; a record kind without a topic appearing on the stream or in a snapshot
