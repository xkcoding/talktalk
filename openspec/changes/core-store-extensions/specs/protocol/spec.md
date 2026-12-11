## MODIFIED Requirements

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

## ADDED Requirements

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
