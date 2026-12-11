## MODIFIED Requirements

### Requirement: Transition observers
For every state-row transition in any store transaction — insert (`from: null`), delete (`to: null`),
or update that changes `state`, `reason` or the JSON value of at least one top-level field — the
store SHALL call every registered observer with a read context of the transaction and
`{entity, id, from, to, fromReason, reason, version, decider, fieldsChanged}`, and SHALL validate,
persist-filter, apply and audit the writes it returns in the same transaction. `fieldsChanged` SHALL
be the sorted top-level field keys whose JSON value changed (added, removed or different): every key
of the inserted fields for an insert, `[]` for a delete, `[]` for an update whose fields are
identical. An update that changes neither state, reason nor any field's JSON value SHALL call no
observer. Observer writes and effects pass the same checks and send gate as a command's
(INV-STORE-012); rounds, bounds and failure handling are those of "Observer failure and bounds".

#### Scenario: Observer writes commit with the transition
- **GIVEN** an observer that inserts record `attention.item/<taskId>` when a task enters `blocked`
- **WHEN** a command moves task T to `blocked`
- **THEN** the record exists after the commit, its audit row has a higher sequence than T's, and the receipt `seq` covers both

#### Scenario: Field-only update fires with the changed keys
- **GIVEN** task T in `awaiting_merge` with fields `{generation: 1, pr: {ci: "pending"}}` and an observer that inserts a record when `fieldsChanged` contains `pr`
- **WHEN** a command updates only T's fields to `{pr: {ci: "green"}}`
- **THEN** the observer is called once with `from` and `to` both `awaiting_merge`, unchanged reason and `fieldsChanged: ["pr"]`, and its record commits in the same transaction as T's update

#### Scenario: No-op update does not fire
- **GIVEN** task T with fields `{generation: 1, pr: {ci: "green", url: "u"}}`
- **WHEN** a command updates T with the same state, no reason and fields `{pr: {url: "u", ci: "green"}}`
- **THEN** the update commits and no observer is called

#### Scenario: Mixed state and field change lists both
- **GIVEN** task T in `running` with fields `{generation: 1}`
- **WHEN** a command moves T to `blocked` with reason `owner_input` and fields `{generation: 2, note: "n"}`
- **THEN** observers are called once with `from: "running"`, `to: "blocked"`, `reason: "owner_input"` and `fieldsChanged: ["generation", "note"]`

#### Scenario: Inserts list their fields and deletes list none
- **WHEN** a command inserts task T with fields `{generation: 1}` and a later command deletes T
- **THEN** observers see `fieldsChanged: ["generation"]` for the insert and `fieldsChanged: []` for the delete

#### Scenario: Field updates by observers feed the next round
- **GIVEN** an observer that, when task A enters `running`, updates only task B's fields, and an observer that inserts a record when `fieldsChanged` of B is non-empty
- **WHEN** a command moves A to `running`
- **THEN** B's fields and the record commit in the same transaction; an observer that updates a row's fields on every transition still aborts with `observer_failed` (cause `observer_depth`) after three rounds and nothing is written
