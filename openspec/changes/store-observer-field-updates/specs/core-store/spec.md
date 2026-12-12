## MODIFIED Requirements

### Requirement: Transition observers
For every state-row change in any store transaction — insert (`from: null`), delete (`to: null`),
or update that changes `state`, `reason` or a field (requirement "Changed field keys") — the store
SHALL call every registered observer with a read context of the transaction and
`{entity, id, from, to, fromReason, reason, version, decider, fieldsChanged}`, and SHALL validate,
persist-filter, apply and audit the writes it returns in the same transaction (INV-STORE-012).

#### Scenario: Observer writes commit with the transition
- **GIVEN** an observer that inserts record `attention.item/<taskId>` when a task enters `blocked`
- **WHEN** a command moves task T to `blocked`
- **THEN** the record exists after the commit, its audit row has a higher sequence than T's, and the receipt `seq` covers both

#### Scenario: Field-only update is not a transition
- **GIVEN** task T in `awaiting_merge` with fields `{generation: 1, pr: {ci: "pending"}}` and an observer that inserts a record when `fieldsChanged` contains `pr`
- **WHEN** a command updates only T's fields to `{pr: {ci: "green"}}`
- **THEN** T makes no state transition (`from` and `to` are both `awaiting_merge`, the reason and `since` are unchanged), yet the observer is called once with `fieldsChanged: ["pr"]` and its record commits in the same transaction as T's update

#### Scenario: No-op update does not fire
- **GIVEN** task T with fields `{generation: 1, pr: {ci: "green", url: "u"}}`
- **WHEN** a command updates T with the same state, no reason and fields `{pr: {url: "u", ci: "green"}}`
- **THEN** the update commits as before (version + 1, one audit row, a receipt and a published row) and no observer is called

#### Scenario: Mixed state and field change lists both
- **GIVEN** task T in `running` with fields `{generation: 1}`
- **WHEN** a command moves T to `blocked` with reason `owner_input` and fields `{generation: 2, note: "n"}`
- **THEN** observers are called once with `from: "running"`, `to: "blocked"`, `reason: "owner_input"` and `fieldsChanged: ["generation", "note"]`

#### Scenario: Field updates by observers feed the next round
- **GIVEN** an observer that, when task A enters `running`, updates only task B's fields, and an observer that inserts a record when `fieldsChanged` of B is non-empty
- **WHEN** a command moves A to `running`
- **THEN** B's fields and the record commit in the same transaction

### Requirement: Observer failure and bounds
Observer writes' transitions SHALL go to observers in the next round, at most three rounds. A
throwing observer, writes that are refused, secret-bearing or fail when applied, a row, record or
lease written twice in the transaction, or transitions left after round three SHALL abort the
transaction with `observer_failed` naming the observer at fault; nothing is written,
receipted or published. Recovery SHALL still complete.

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

#### Scenario: Depth failure names the chaining observer
- **GIVEN** a read-only observer that returns nothing, and an observer that updates the next task's fields on every transition, with tasks 0 to 4 present
- **WHEN** a command updates only task 0's fields
- **THEN** after three observer rounds the commit aborts with `observer_failed` naming only the chaining observer (cause `observer_depth`), and no task changes

#### Scenario: Observer failure does not stop recovery
- **GIVEN** an `in_flight` once effect whose `onUnknown` hook moves a task, and an observer that throws on that transition
- **WHEN** recovery runs
- **THEN** the row becomes `unknown` without its hook, the refusal is audited with code `observer_failed`, an unattended marker is recorded, and recovery completes

#### Scenario: A deletion-safety refusal does not stop recovery
- **GIVEN** an `in_flight` once effect whose `onUnknown` hook deletes task T and arms a timer on T
- **WHEN** recovery runs
- **THEN** the row becomes `unknown` without its hook, the refusal is audited with code `conflict`, an unattended marker with code `conflict` is recorded, T still exists, and recovery completes

## ADDED Requirements

### Requirement: Changed field keys
`fieldsChanged` SHALL list, sorted, the top-level field keys whose value as stored changed: added,
removed or different, over own keys only, comparing values as the store persists them. An insert
SHALL list every key of its fields and a delete none. An update patch SHALL remove a key set to
`undefined`.

#### Scenario: Inserts list their fields and deletes list none
- **WHEN** a command inserts task T with fields `{zeta: 1, alpha: {b: 2}, generation: 1}` and a later command deletes T
- **THEN** observers see `fieldsChanged: ["alpha", "generation", "zeta"]` for the insert and `fieldsChanged: []` for the delete

#### Scenario: A removal patch lists the removed keys
- **GIVEN** task T with fields `{generation: 1, pr: {ci: "green"}}`
- **WHEN** a command updates T with the typed patch `{pr: undefined}`
- **THEN** T's stored fields are `{generation: 1}` and observers see `fieldsChanged: ["pr"]`

#### Scenario: Prototype-named keys are ordinary keys
- **WHEN** commands add, change and remove own fields named `__proto__`, `toString` and `constructor`
- **THEN** each of those keys appears in `fieldsChanged` of the update that touched it

#### Scenario: Values compare as stored
- **GIVEN** task A with fields `{pr: []}` and task B with fields `{pr: [null]}`
- **WHEN** each is updated with a patch whose `pr` is a one-element array with a hole (stored as `[null]`)
- **THEN** observers see `fieldsChanged: ["pr"]` for A and are not called for B
