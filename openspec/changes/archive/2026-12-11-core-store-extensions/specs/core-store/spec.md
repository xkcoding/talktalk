## MODIFIED Requirements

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

## ADDED Requirements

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
