# Tasks

All tests run under the isolation preload (ADR 0003 §2.4): real SQLite files only in the temp HOME,
injected ports, no wall clock or sleeps, `--randomize`. Each gap starts with a test that fails on the
pre-change code (R11); the failure is quoted in the PR. Paths touched: `apps/core/src/store/**`,
`packages/protocol/src/**`, `packages/protocol/test/**`, `packages/protocol/invariants.json`, and this
change directory.

## 1. Artifacts

- [x] 1.1 Write proposal, design, spec deltas (`core-store`, `protocol`) and tasks. Verify: `openspec validate core-store-extensions --strict`

## 2. Delete with tombstones (gap 1)

- [x] 2.1 Add `{op: "delete"}` to `Change` with version CAS, `not_found`, one audit row (`to: null`, refs `{op, version}`), a `deleted` tombstone on the stream, and `op` on `row` events; snapshots omit deleted rows. Verify: `bun test apps/core/src/store/delete.test.ts`

## 3. Commit receipts (gap 2)

- [x] 3.1 Store migration v4 (`receipts.seq`), receipt inserted after the writes with `seq = MAX(audit.seq)`, `receipt: {seq, at}` on every receipted outcome, duplicates return the stored values; add the `store-v4.sql` released-schema fixture. Verify: `bun test apps/core/src/store/receipts.test.ts apps/core/src/store/migrate.test.ts apps/core/src/store/commit.test.ts`

## 4. Module record kinds (gap 3)

- [x] 4.1 Add `registerRecordKind`, `recordTableSql`, `Writes.records` (insert/update/delete with CAS, audit, persist filters), `ctx.record/records`, `record` events and `Snapshot.records`; reject protocol entity names, names without a namespace and unregistered namespaces. Verify: `bun test apps/core/src/store/records.test.ts`

## 5. Transition observers (gap 4)

- [x] 5.1 Add `registerTransitionObserver` and run observers inside `applyWrites` in at most three rounds; throw `observer_failed` on a throwing observer, refused or secret-bearing writes, a row changed twice, or depth exhaustion (INV-STORE-012). Verify: `bun test apps/core/src/store/observers.test.ts`
- [x] 5.2 Recovery re-runs an `in_flight` row's class rule without its hook when the transaction fails with `observer_failed` (audited, unattended marker). Verify: `bun test apps/core/src/store/observers-recovery.test.ts apps/core/src/store/recovery.test.ts`
- [x] 5.3 The statement fault matrix still finds no partial commit with the new statement order. Verify: `bun test apps/core/src/store/commit-faults.test.ts apps/core/src/store/fault-matrix.test.ts`

## 6. Change identity (gap 5)

- [x] 6.1 Add optional `op`/`rowVersion` to the `changed` schema with consistency checks, `changeIdentity(frame)`, the client dedupe rule of the protocol delta (INV-PROTOCOL-008), protocol version 1.1. Verify: `bun test packages/protocol/test/client-store.test.ts packages/protocol/test/owner-messages.test.ts`

## 7. Committed view

- [x] 7.1 Test that `subscribe()` + `snapshot()` in one synchronous turn, filtered by `seq > snapshot.seq`, misses and duplicates nothing while a commit's publication is pending (design D6). Verify: `bun test apps/core/src/store/committed-view.test.ts`

## 8. Registry, documentation, review

- [x] 8.1 Register INV-STORE-012 and INV-PROTOCOL-008 (owner `core-store-extensions`) and document the new interfaces in `apps/core/src/store/README.md`. Verify: `bun test packages/protocol/test/invariant-registry.test.ts`
- [x] 8.2 Review the interface table of design.md with the C5 and C10 owners. Verify: manual: the lead confirms `core-transport` and `attention-notifications` can call every interface they list (delete tombstones, receipt seq/at, record kinds, transition observer, committed view, change identity) without editing `store/` or `packages/protocol/src/client/`
  - Lead confirmation (2026-12-11): Codex cross-review round 1 Task B mapped every C5/C10 consumer requirement to these interfaces; the gaps it found (publication order, observer failure handling, legacy receipts, lease conflicts) were fixed in rounds 1-3. What remains (C5 buffer limits and connection generations, C10 worker/dedupe/projections) is owned by those changes.

## 9. Gates

- [x] 9.1 Run the repository gates. Verify: `openspec validate --all --strict && bun run check && committed --config committed.toml origin/main..HEAD`

## 10. Cross-review rework (Codex findings 1–8, Task B)

- [x] 10.1 Publish in the writer's continuation of each COMMIT and queue re-entrant deliveries, so publication follows audit seq order across busy retries and nested commits (finding 1). Verify: `bun test apps/core/src/store/publication-order.test.ts apps/core/src/store/committed-view.test.ts`
- [x] 10.2 Classify failures while applying observer writes (constraints, StoreErrors) as `observer_failed`, so commits roll back and recovery takes the refused-hook fallback (finding 2). Verify: `bun test apps/core/src/store/observers-recovery.test.ts`
- [x] 10.3 Report observer refusals with the observer name and a code-defined cause only, persist-filtered; never the exception text (finding 3). Verify: `bun test apps/core/src/store/observers.test.ts`
- [x] 10.4 Backfill receipts written before store v4 with the audit watermark at migration (at least 1) and floor new receipt seqs at 1; regenerate the store-v4 fixture (finding 4). Verify: `bun test apps/core/src/store/receipts.test.ts apps/core/src/store/migrate.test.ts`
- [x] 10.5 Allow at most one lease op per lease name per transaction (decision and all observer rounds), so conflicting acquires abort with `observer_failed` (finding 5). Verify: `bun test apps/core/src/store/observers.test.ts`
- [x] 10.6 Refuse deleting a row or record referenced by an armed timer, held lease or pending/claimed effect unless the same write set disarms, releases or supersedes it (finding 6). Verify: `bun test apps/core/src/store/delete-dependencies.test.ts`
- [x] 10.7 Keep versions monotonic per key across delete and re-insert with `deleted_keys` (store migration v4) (finding 7). Verify: `bun test apps/core/src/store/delete.test.ts apps/core/src/store/migrate.test.ts`
- [x] 10.8 Run the commit-time validation and persist filters on `store.transact()` writes (finding 8). Verify: `bun test apps/core/src/store/records.test.ts apps/core/src/store/recovery.test.ts`
- [x] 10.9 Deep-freeze change-event images before delivery (review Task B). Verify: `bun test apps/core/src/store/publication-order.test.ts`

## 11. Cross-review round 2 (Codex)

- [x] 11.1 Collapse the unreleased store migrations into one v4 (`receipts.seq` backfill and `deleted_keys`), regenerate `store-v4.sql` from the v3 fixture, drop `store-v5.sql`, and test v3 → v4 covering both (round-2 findings 1, 4). Verify: `bun test apps/core/src/store/migrate.test.ts apps/core/src/store/receipts.test.ts`
- [x] 11.2 Check deletion safety on the transaction's final state (after the write set and every observer round), counting dependents created or re-armed in it and attributing observer-made ones to the observer; a firing timer may delete its own subject (round-2 findings 2, 5). Verify: `bun test apps/core/src/store/delete-dependencies.test.ts`
- [x] 11.3 Validate each observer's writes on their own, then apply each round's writes merged like one decision so the outcome does not depend on registration order; name the failing observer of a merged-apply failure via a savepoint probe (round-2 finding 3). Verify: `bun test apps/core/src/store/observers.test.ts apps/core/src/store/observers-recovery.test.ts`
- [x] 11.4 Strengthen the two survivor tests: `store.transact()` with a reserved record field that only validation refuses, and a decision release plus observer acquire on one lease that only lease-key tracking refuses (round-2 test notes). Verify: `bun test apps/core/src/store/records.test.ts apps/core/src/store/observers.test.ts`
- [x] 11.5 Take the refused-hook fallback for any deterministic refusal while applying a recovery `in_flight` transaction (not only `observer_failed`), so a deletion-safety `conflict` cannot stop start-up (round-3 finding 1). Verify: `bun test apps/core/src/store/observers-recovery.test.ts apps/core/src/store/recovery.test.ts`
- [x] 11.6 Attribute a merged-round apply failure by leave-one-out over the merged set (probed in rolled-back savepoints), naming every observer of the round unless exactly one removal makes the rest apply (round-3 finding 2). Verify: `bun test apps/core/src/store/observers-recovery.test.ts`
