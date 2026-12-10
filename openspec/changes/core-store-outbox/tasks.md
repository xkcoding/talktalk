# Tasks

All tests run under the isolation preload (ADR 0003 §2.4): real SQLite files only in the temp HOME,
injected Clock / Scheduler / Random / IdGen, no wall clock or sleeps, `--randomize`. Test titles
name the invariant id they prove. Paths touched: `apps/core/src/kernel/**`, `apps/core/src/store/**`,
plus the coordination file in 1.2.

## 1. Prerequisites and coordination

- [x] 1.1 Confirm C0 `protocol` is merged with the error codes listed in design.md "Interfaces consumed" and that the registry holds this change's new ids (INV-STORE-008…011, INV-OUTBOX-005…007). Verify: `bun -e 'const r=await Bun.file("packages/protocol/invariants.json").json();const ids=new Set(r.invariants.map(i=>i.id));const need=["INV-STORE-001","INV-STORE-005","INV-STORE-006","INV-STORE-007","INV-STORE-008","INV-STORE-009","INV-STORE-010","INV-STORE-011","INV-OUTBOX-001","INV-OUTBOX-002","INV-OUTBOX-003","INV-OUTBOX-004","INV-OUTBOX-005","INV-OUTBOX-006","INV-OUTBOX-007"];const miss=need.filter(i=>!ids.has(i));if(miss.length){console.error(miss);process.exit(1)}'`
- [x] 1.2 Create `apps/core/bunfig.toml` preloading `packages/testkit/src/preload.ts` (coordination item: only this change creates it; C2/C3 reuse it). Verify: `bun test packages/testkit/test/test-roots.test.ts`

## 2. Kernel ports

- [x] 2.1 Implement Clock (wall + monotonic), Scheduler, Random, IdGen ports and deterministic fakes in `apps/core/src/kernel/`. Verify: `bun test apps/core/src/kernel/ports.test.ts` (timer fires exactly at the advanced time; same seed gives identical ids)
- [x] 2.2 Implement the seeded interleaving scheduler and seed reporting. Verify: `bun test apps/core/src/kernel/interleave.test.ts` (a planted failing interleaving reproduces with its printed seed)

## 3. Opening the store

- [x] 3.1 Implement open: single writer lock, WAL, `synchronous=FULL`, `fullfsync`, `checkpoint_fullfsync`, pragma read-back, integrity check that never modifies the file, typed errors `store_locked` / `store_corrupt`. Verify: `bun test apps/core/src/store/open.test.ts`
- [x] 3.2 Implement namespaced migrations with checksums, pre-migration backup, per-migration transaction, refusal on checksum mismatch / newer schema / failure (INV-STORE-007, INV-STORE-009), and the released-schema fixture runner (fixtures under `apps/core/src/store/fixtures/`). Verify: `bun test apps/core/src/store/migrate.test.ts`

## 4. Commit pipeline

- [x] 4.1 Implement `commit()`: receipts with payload digest (duplicate returns the recorded result, rejections receipted, `command_id_conflict`), version CAS with `stale_version`, `{state, since, reason?, asOf, version}`, audit rows with mandatory decider, append-only triggers, gapless sequence, publish and worker wake-up after commit only (INV-STORE-001, -005, -008, -010, INV-OUTBOX-001). Verify: `bun test apps/core/src/store/commit.test.ts`
- [x] 4.2 Implement the statement fault hook and the child-process SIGKILL harness; prove no partial commit after every statement, in-process and with a real crash. Verify: `bun test apps/core/src/store/commit-faults.test.ts`
- [x] 4.3 Implement `SQLITE_BUSY` absorption with bounded backoff and read-only mode on other commit failures (INV-STORE-006). Verify: `bun test apps/core/src/store/busy.test.ts` (forced busy commits once; forced `SQLITE_FULL` gives `store_unavailable`, health `read_only`, no claims, reads still work)
- [x] 4.4 Implement persist filters on every written string field, refusing with `secret_in_payload` that names the field only. Verify: `bun test apps/core/src/store/persist-filter.test.ts`

## 5. Outbox

- [x] 5.1 Implement effect registration (class, deadline, retry, probe, onUnknown; undeclared class = `once`), claim CAS with epoch and lease, `in_flight` CAS on epoch, stale-result rejection with audit (INV-OUTBOX-003, -007). Verify: `bun test apps/core/src/store/outbox-claim.test.ts` (includes a fast-check property over ≥ 10,000 generated claim/lease/result sequences)
- [x] 5.2 Implement the send gate: precondition kind registry, evaluation inside the `in_flight` transaction, `superseded(precondition_failed | precondition_unknown_kind)` with executor never invoked (INV-OUTBOX-004). Verify: `bun test apps/core/src/store/outbox-gate.test.ts`
- [x] 5.3 Implement serial-key claimability and `supersede(serialKey, reason)` within a handler transaction, with new effects of that transaction left `pending` (INV-OUTBOX-005). Verify: `bun test apps/core/src/store/outbox-serial.test.ts` (cancel scenario: R2/R3 superseded, R1 untouched, R4 claimable only after R1 is terminal)
- [x] 5.4 Implement result kinds `completed | failed | ambiguous`, deadline expiry with epoch raise and late-result evidence, idempotent retry policy, bounded probe retries (INV-OUTBOX-006). Verify: `bun test apps/core/src/store/outbox-results.test.ts`
- [x] 5.5 Implement `unknown` handling: module `onUnknown` hook in the same transaction, `effect.resolve` (owner actor only), confirmed-fact resolvers, no transition back to `pending` (INV-OUTBOX-002). Verify: `bun test apps/core/src/store/outbox-unknown.test.ts`

## 6. Timers, leases, snapshots

- [x] 6.1 Implement durable timers (`timer.fired` keyed by timer id, re-arm at start, fire-once after downtime, disarm in transaction) (INV-STORE-011). Verify: `bun test apps/core/src/store/timers.test.ts`
- [x] 6.2 Implement named leases with epoch fencing and expiry of previous-boot leases. Verify: `bun test apps/core/src/store/leases.test.ts`
- [x] 6.3 Implement `snapshot(topics)` from one read transaction with `seq`, and the change stream tagged with audit sequence. Verify: `bun test apps/core/src/store/snapshot.test.ts` (snapshot between commits reports `seq = 40`; change 41 published after it; no miss, no duplicate)

## 7. Recovery and crash matrix

- [ ] 7.1 Implement `recovery.run`: integrity → migrate → expire claims and leases → class rules for `in_flight` rows → re-arm timers → module hooks in declared order, under one boot id, idempotent when interrupted. Verify: `bun test apps/core/src/store/recovery.test.ts`
- [ ] 7.2 Write one test per crash point of overview §8.1 (crash before COMMIT, after COMMIT before publish, pending, claimed, in_flight idempotent / probeable / once, effect done but result not committed) on a real file with a real process crash. Verify: `bun test apps/core/src/store/crash-matrix.test.ts`
- [ ] 7.3 Write the seeded crash model test (≥ 1,000 seeds; random crash point; asserts no `once` re-execution, no lost `pending`, every crashed `once` row ends `unknown` or resolved by fact/owner). Verify: `bun test apps/core/src/store/crash-model.test.ts`

## 8. Acceptance metrics and documentation

- [ ] 8.1 Write the acceptance metrics suite that runs the property, fault-injection and crash suites and prints each count against the targets of the "Acceptance metrics" requirement, failing on any miss. Verify: `bun test apps/core/src/store/acceptance.test.ts`
- [ ] 8.2 Document the registration interfaces (migrations, entities, effects, preconditions, resolvers, recovery hooks, persist filters) for consuming changes in `apps/core/src/store/README.md`. Verify: manual: the lead checks that each interface in design.md "Interfaces provided" is documented with one example and that C9–C13 authors can register without editing `store/`
- [ ] 8.3 Review the crash-matrix and acceptance outputs. Verify: manual: the lead reads the output of 7.2, 7.3 and 8.1 and confirms every overview §8.1 row has a passing test and every metric meets its target

## 9. Gates

- [ ] 9.1 Run the repository gates. Verify: `openspec validate --all --strict && bun run check:fast` (paste the summary table)
