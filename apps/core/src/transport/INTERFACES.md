# Transport dependency acceptance

Task 1.1, verified against merged PR #15 (`66830dc`), 2026-12-11.
Lead confirmation: `72acf15`, core-store-extensions task 8.2.

| Requirement                | Accepted interface                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Atomic committed view      | `Store.subscribe(topics, listener)` then `Store.snapshot(topics)` in one synchronous turn, with no await; retain only events above the snapshot cut                             |
| Immutable committed images | Store materializes images in the transaction and deep-freezes events before publication                                                                                         |
| Deletion                   | `Writes.changes` CAS delete; `ChangeEvent.kind = deleted`; deletion must clear dependent timers, leases and pending effects                                                     |
| Snapshot completion        | Protocol snapshot `chunk.index/last`, fixed `seq/asOf` across chunks                                                                                                            |
| Same-sequence rows         | Protocol 1.1 `op/rowVersion`, `changeIdentity(frame)`; transport never deduplicates solely by seq                                                                               |
| Durable command results    | `Store.commit`, canonical digest including actor, `CommitOutcome.receipt {seq, at}`; duplicates preserve the original receipt                                                   |
| Helper verification        | Transport registers a private `transport.helper` record kind on an internal-only topic, stores verifiers via `Writes.records`, and reads them via committed read-only snapshots |
| Lifetime revocation        | Transport-owned transition observer can revoke registrations in the terminal transition's transaction                                                                           |

Registry inspection confirmed INV-TRANSPORT-001/002/003 and INV-PROTOCOL-004 are
registered to core-transport. Their acceptance tests remain transport work.

Dependency verification (not transport acceptance):

```sh
bun test apps/core/src/store/committed-view.test.ts \
  apps/core/src/store/publication-order.test.ts apps/core/src/store/receipts.test.ts \
  apps/core/src/store/records.test.ts apps/core/src/store/delete.test.ts \
  packages/protocol/test/client-store.test.ts packages/protocol/test/owner-messages.test.ts \
  --randomize
```

Result: 90 passed, 0 failed, 370 assertions, seed 3272161448.
Tests used the repository isolation preload and temporary store files. Main specs have not yet
incorporated the extension at archive time; the merged extension design's Interfaces
table and store README are the current additive contract, as directed by the owner.
