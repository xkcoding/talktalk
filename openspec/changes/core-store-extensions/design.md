# Design: core-store-extensions

## Context

See `proposal.md`. First-hand sources: the merged store (`apps/core/src/store/types.ts`,
`registry.ts`, `writes.ts`, `commit.ts`, `store.ts`, `writer.ts`, `recovery.ts`), the merged protocol
client (`packages/protocol/src/client/store.ts`, `owner/messages.ts`, `version.ts`), the C1 design
(`openspec/changes/archive/2026-12-10-core-store-outbox/design.md` D1, D2, D7), and the consumer
designs: C5 `openspec/changes/core-transport/design.md` ("Snapshot/live handoff", "Dependency
interfaces") and C10 `openspec/changes/attention-notifications/design.md` (D1, D4, "Interfaces
consumed").

Facts from the code that shape the decisions:

- `Writer.run` executes the whole transaction synchronously inside one call
  (`db.transaction(fn).immediate()`); only `SQLITE_BUSY` retries wait on the Scheduler. The store
  publishes in `#afterCommit`, after `await writer.run(...)` resolved, so between `COMMIT` and publish
  there is at least one microtask boundary.
- Each state-row change already gets its own audit row and therefore its own `seq`
  (`writes.ts` `applyChanges`); the change stream is published sorted by `seq`.
- Every write a handler or hook returns is checked by `validateWrites` and `findSecret` before it is
  applied (`commit.ts`, `outbox-rules.ts` `guardHook`, `recovery.ts` `refusal`).
- The protocol `changed` frame already has `row: null` ("the row left the topic"); what the client
  lacks is a way to tell two frames with the same `seq` apart.

## Goals / Non-Goals

**Goals:** close the five verified gaps with the smallest interfaces C5 and C10 can call without
editing `store/`; keep every C1 guarantee (atomicity, gapless audit, persist filters, publish after
commit, recovery never blocked by a module hook).

**Non-Goals:** transport buffering, resnapshot limits and generations (C5); attention item rules
(C10); durable replay; a second state-machine framework for module rows.

## Decisions

### D1. Delete is a third `Change` op; the stream carries a tombstone

`{op: "delete", entity, id, expectedVersion, decider, refs?}`. Validation: the row must exist
(`not_found`), `expectedVersion` must match (`stale_version`, receipted like an update). The store
deletes the row, writes one audit row `{from: <last state>, to: null, refs: {op: "delete", version}}`
and emits `{kind: "deleted", seq, topic, entity, id, version}` where `version` is the deleted row's
last version. Snapshots read current tables, so a deleted row is simply absent — "snapshot
replacement" (the client replaces its whole view) removes it. Record kinds (D3) use the same
tombstone shape.

- No reason on delete: a protocol reason belongs to a target state, and a delete has none.
- Alternative: a soft-delete state per entity. Rejected: the protocol has no such state, and every
  topic would need a filter; a row that leaves the topic is exactly what `row: null` already means.

### D1a. Version fence across incarnations (review finding #7)

A delete followed by a re-insert would restart the key at version 1, so a delayed command holding
`expectedVersion: 1` from the first incarnation would act on the second. Store migration v4 also adds
`deleted_keys (entity, id, version)`: a delete records the row's last version (for records `entity` is
the kind), and an insert takes `MAX(version) + 1` from it (1 for a never-deleted key). Versions of a
key are therefore monotonic for its lifetime. Alternative: forbid key reuse. Rejected: modules
legitimately recreate keys (C5 re-registers a helper under the same lane id), and the fence gives
them that safely. The tombstone row is small and never deleted (v1 keeps all, overview §12.1 Q15).

### D1b. Deletion safety (review finding #6)

Timer subjects, lease names and effect subjects are free strings, so a reference to a deleted row is
not a fence: the timer would still fire, the lease stay held and the effect pass the send gate unless
its module registered an existence precondition. The store therefore refuses a transaction that
deletes a row (state row or record) and ends with an armed timer whose subject, a held lease whose
name or a `pending`/`claimed` effect whose subject is the row's `<id>` or `<entity>:<id>`
(`<kind>:<id>` for a record). The check reads the transaction's final state, after the decision's
writes and every observer round (`dependencies.ts`, review round 2): cleanup anywhere in the
transaction counts (a disarm, a release, a supersede, and the firing timer itself, so a timer
handler may delete its own subject), and so does a dependent created, acquired or re-armed in the
same transaction (including by an observer, and a disarm followed by a re-arm). The refusal is
`conflict` when the decision is at fault, or `observer_failed` (cause `conflict`) naming the observer
that deleted the row or created the dependent; nothing is written either way. It is not receipted:
it is a module's cleanup mistake, like a missing decider. `in_flight` effects are
not dependents (they cannot be withdrawn; their class rules apply). The `<id>` / `<entity>:<id>`
convention is the contract modules use for subjects that refer to rows.

### D2. Receipt `seq`/`at` stored on the receipt row

`CommitOutcome` becomes `{ok: true, value, duplicate, receipt: {seq, at}}` or
`{ok: false, error, duplicate, receipt?}` (`receipt` present iff the outcome was receipted, i.e. a
handler rejection or a domain refusal; absent for unreceipted refusals such as `store_unavailable`,
`secret_in_payload`, `command_id_conflict`, `observer_failed`).

- `seq` = the highest audit sequence at the end of the command's transaction (`MAX(audit.seq)` read
  after the command's writes). Every change event of the command therefore has `seq ≤ receipt.seq`,
  so a client whose subscription has reached `receipt.seq` shows the command's effects. A command that
  writes no audit row gets the current watermark. After `startStore()` the boot audit row exists, so
  `seq ≥ 1` as the protocol requires.
- `at` = the transaction time already stored in `receipts.at`.
- Store migration v4 adds `receipts.seq` and backfills every existing receipt with the audit
  watermark at migration time, `MAX(1, MAX(audit.seq))` (review finding #4): it covers every change of
  every earlier command and satisfies the protocol's `seq >= 1`, and duplicates of those commands keep
  returning it. New receipts use the same `MAX(1, …)` floor. The receipt insert moves after the writes
  (same transaction, so atomicity is unchanged). A duplicate reads both columns back.
- Alternative: one extra audit row per command so each command owns a `seq`. Rejected: it doubles the
  audit volume and changes every existing audit trail and test for no consumer benefit.

### D3. Module record kinds, separate from protocol entities

```ts
registry.registerMigrations("attention", [{ version: 1, sql: recordTableSql("attention_items") }]);
registry.registerRecordKind({ kind: "attention.item", table: "attention_items", topic: "attention" });
// in a handler or observer:
{ records: [{ op: "insert", kind: "attention.item", id, fields: { … }, decider: "rule:attention.open" }] }
```

- `kind` is `<namespace>.<name>`; `namespace` must already be registered with `registerMigrations`
  (the module's own namespace, never `store`). The dot makes a collision with a protocol `EntityId`
  impossible, and the prefix names the owning module.
- Table shape (`recordTableSql`): `id, version, as_of, fields`. No `state`/`since`/`reason` columns
  and no transition table: module rows (attention items, notification candidates, helper verifiers)
  have module-defined lifecycles that the protocol does not list. A module that wants a status keeps
  it in `fields`.
- Ops: `insert` (version 1), `update` with `expectedVersion` (CAS, shallow merge of `fields`),
  `delete` with `expectedVersion`. One audit row per op: `entity = kind`, `refs: {op, version}`
  (module refs nested under `refs.refs`). A `(kind, id)` changes at most once per transaction.
- Reads: `ctx.record(kind, id)` and `ctx.records(kind)` inside the transaction.
- Topic optional: with a topic, `snapshot(topics).records` lists the rows and the stream emits
  `{kind: "record", seq, topic, op, record}` / tombstones; without one the rows never leave the core
  (C5 helper verifiers).
- Persist filters: `records` is part of `Writes`, so the existing `findSecret(filters, writes, "")`
  in `commit.ts`, `guardHook` and recovery covers it without new code paths; tests prove it.
- Observers are not called for record ops (D4): records are the observers' output, not state-machine
  transitions.
- Alternative: let `registerEntity` accept any name. Rejected: it would drop the protocol state and
  transition guard for protocol entities (`validate.ts` relies on `statesOf(entity)`), weakening the
  path C0's invariants depend on. Alternative: modules write their tables with raw SQL in a hook.
  Rejected: no CAS, no audit, no persist filter, no change stream.

### D4. Transition observers run inside `applyWrites`, in bounded rounds

```ts
registry.registerTransitionObserver("attention", (ctx, t) => /* Writes | undefined */);
// t = { entity, id, from, to, fromReason, reason, version, decider }
```

- Called for every state-row change that is a transition: insert (`from: null`), delete (`to: null`),
  and update where `state` or `reason` changed (field-only updates are not transitions). `fromReason`
  lets C10 tell `blocked(dependency) → blocked(owner_input)` apart.
- Placement: inside `applyWrites`, the one function every write path uses (command commit, outbox
  results and hooks, timers, recovery, store-internal transactions). C10's rule therefore cannot be
  bypassed by a path that forgot to call it.
- `ctx` is a `ReadContext` over the writer connection: it sees the transaction's writes so far. No
  I/O is offered; observers must be deterministic.
- Round rule: round 0 is the decision's own writes. The transitions of round *k* are passed, in
  order, to every observer (registration order) in round *k + 1*; their writes are merged, checked
  (deciders, `validateWrites`, persist filters, "a row or record changes at most once per
  transaction" across all rounds) and applied; their transitions feed round *k + 2*. At most
  `MAX_OBSERVER_ROUNDS = 3` observer rounds run; if round 3 still produces transitions, the commit
  aborts. This bounds work while still letting an observer's own state change reach the other
  observers (a state change made by an observer is not exempt from C10's rule).
- Fail closed: an observer that throws, writes that fail validation or a persist filter, writes that
  fail while being applied (a constraint such as a module's unique index, or a StoreError; review
  finding #2), a row changed twice, or the depth limit → `StoreError("observer_failed", …, {observer, cause})`; the transaction
  rolls back; nothing is receipted, written or published. Wire code `internal`.
- Composition (review round 2, finding 3): each observer's writes are validated and filtered on their
  own, so a refusal names its observer; then the round's writes are merged and applied as one write
  set in the order of a single decision (changes, records, audit, supersede, effects, timers, leases),
  so a supersede by one observer never withdraws another observer's replacement effect, and the
  outcome does not depend on registration order. Deletion safety reads the final state (D1b), so
  cleanup by any observer is visible to a delete by another. If applying the merged set fails, the
  store names the observer by leave-one-out over the merged set (review round 3, finding 2): for each
  observer it probes, in a savepoint that is always rolled back, whether the merged writes of all the
  others apply; the one observer whose removal makes them apply is named. Replaying observers one at
  a time would change the apply order (a record that needs another observer's row would fail first)
  and blame a valid observer. When no single removal or several removals succeed (the failure needs a
  combination), every observer of the round is named.
  An environment failure (a non-constraint
  SQLite code such as disk full) is not the observer's refusal: it stays `store_unavailable` and
  read-only mode, as for any commit.
- Recovery: C1 guarantees a faulty module hook cannot stop start-up. If applying a recovery
  `in_flight` transaction's writes is refused (`observer_failed`, the final-state deletion check's
  `conflict`, a module constraint: any StoreError other than the environment failures
  `store_unavailable` and `store_busy`; review round 3, finding 1), recovery re-runs that row's class
  rule without its module hook (audited as refused with that code, unattended marker with that code),
  exactly like a refused hook today. The
  worker already turns a non-transient result failure into `effect.unrecordable` (no hooks, no state
  changes, so no observers).
- Authorization scope: observers decide nothing the owner has not authorized elsewhere; they only add
  rows/records/effects that are checked like a command's. Effects they enqueue pass the send gate.
- Alternative: run observers once, never on observer writes. Rejected: a state change made by an
  observer would escape C10's rule. Alternative: unbounded fixpoint. Rejected: an observer bug could
  loop forever inside the writer.

### D5. Change identity on the wire; the store keeps one `seq` per event

The coordinator offered two options: change identity, or a guaranteed distinct `seq` per emitted row.
The store does emit one audit `seq` per event (D1–D4 keep that), but C5 may emit rows that have no
audit row of their own (e.g. the `needs_you` counter derived per transaction), and its design asks
for the tuple. We pick the tuple on the wire:

- `changed` gains optional `op: "insert" | "update" | "delete"` and `rowVersion` (the row's version;
  for a delete, the removed row's last version). The decoder checks consistency
  (`op === "delete"` iff `row === null`; `rowVersion === row.version` when both are present). The core
  sends both; optional keeps 1.0 frames decodable. Protocol version 1.0 → 1.1 (spec "Protocol change
  control": adding optional fields bumps minor).
- Client rule (`SubscriptionStore.applyChanged`): identity `(seq, entity, id, rowVersion, op)`, with
  `rowVersion` defaulting to `row.version` and `op` to `delete`/`update` from `row` for 1.0 frames.
  Drop when `seq` < the last applied `seq`; drop when `seq` equals the snapshot's `seq` (the snapshot
  reflects every change ≤ its `seq`); drop when `seq` equals the last applied change's `seq` and the
  identity was already applied at that `seq`; otherwise apply. Only the identities of the current
  `seq` are kept, so memory is bounded by one transaction's rows.
- Store side: `ChangeEvent` exposes everything the tuple needs (`seq`, entity/kind, id, version, op).
- Alternative: guarantee distinct `seq` and keep the client rule. Rejected as the only defence: it
  would constrain every future derived row to own an audit row, and a violation loses rows silently.

### D6a. Publication follows commit order (review finding #1)

The merged C1 published after `await writer.run(...)`, so a command whose `COMMIT` happened inside a
busy-retry continuation needed more promise hops to reach publication than a command that committed
right after it; publication order could invert (`[3, 2]`), and the protocol client then drops the
lower sequence. Fix: `Writer.run(label, body, after)` calls `after` synchronously in the same
continuation as the `COMMIT` (also after a busy retry), and the store publishes there. A subscriber
that commits while handling an event re-enters the store; its work is queued behind the current
commit's delivery (`Store.#afterCommit` drain loop), so every subscriber sees sequence order.

- Alternative considered: a FIFO writer queue so a busy-retrying command keeps its place. Not
  adopted: publication order is already guaranteed without it, and it changes C1's tested timer
  semantics (two INV-STORE-011 tests rely on a disarm overtaking a firing that waits on a busy
  writer; with a FIFO they deadlock). A reorder buffer keyed by sequence was also unnecessary once
  publication is synchronous with the commit.

### D6. `openCommittedView(topics)` is satisfiable with `subscribe()` + `snapshot()`; no new method

Argument from the code: commits happen in synchronous blocks (`Writer.run` → `db.transaction()`) and
are published in the same continuation (D6a); `snapshot()` is synchronous on its own read
connection. If a caller calls `subscribe(topics, l)` and then `snapshot(topics)` in the same
synchronous turn, no transaction can commit between the two calls. Two cases remain:

1. The view is opened from a subscriber while a commit is being delivered: that commit's rows are in
   the snapshot (`seq ≤ cut`) and its events may still reach the new listener. They must be dropped
   by `seq ≤ snapshot.seq` — the same rule the client applies (D5).
2. A transaction that commits after the turn has every `seq > cut` and is published to the already
   registered listener.

So no committed change can fall between the cut and the subscription, and none is delivered twice
after filtering. C5 composes it as:

```ts
function openCommittedView(store: Store, topics: readonly string[], onEvent: (e: ChangeEvent) => void) {
  let cut = Number.POSITIVE_INFINITY; // nothing passes until the snapshot is taken
  const close = store.subscribe(topics, (event) => event.seq > cut && onEvent(event));
  const snapshot = store.snapshot(topics); // same synchronous turn as subscribe()
  cut = snapshot.seq;
  return { snapshot, close };
}
```

Events carry row images read inside their own transaction (`readState` after the write), never
re-read later, so they are committed images (C5: "not lazily read the newest rows after the event").
A test (`committed-view.test.ts`) opens the view from a subscriber while a commit is being delivered
and after every position of a batch of unawaited commits, keeps committing, and checks that snapshot + filtered events equal the final state with no miss and no
duplicate. Alternative: add `Store.openCommittedView`. Not needed; the composition is five lines and
the rule (`seq > cut`) is the protocol's own.

### D7. Invariants

Two ids, registered in `packages/protocol/invariants.json` with owner `core-store-extensions`:
INV-STORE-012 (observer writes commit in the same transaction as the transition, or nothing commits)
and INV-PROTOCOL-008 (client deduplication never drops a committed change whose identity it has not
applied or that the snapshot does not reflect).

## Interfaces provided (for C5 and C10)

| Interface | Consumer |
|---|---|
| `Change {op: "delete", entity, id, expectedVersion, decider, refs?}` | C5 (removals), any module |
| `ChangeEvent` `kind: "row" \| "record" \| "deleted" \| "outbox"`, each with `seq`, `topic`; `op`, `version` on rows/records/tombstones | C5 |
| `CommitOutcome.receipt: {seq, at}` (on every receipted outcome; duplicate returns the original) | C5 `result` frame |
| `registry.registerRecordKind({kind, table, topic?})`, `recordTableSql(table)`, `Writes.records`, `ctx.record(kind, id)`, `ctx.records(kind)`, `Snapshot.records` | C10 items and candidates, C5 helper verifiers |
| `registry.registerTransitionObserver(name, (ctx, transition) => Writes \| undefined)` | C10 D1 |
| `subscribe()` + `snapshot()` in one synchronous turn, filter `seq > snapshot.seq` (D6) | C5 `openCommittedView` |
| Protocol `changed{…, op?, rowVersion?}`, `changeIdentity(frame)`, client dedupe rule | C5, C4 shell |

## Risks / Trade-offs

- [Observer throws deterministically on some transition] → that command can never commit; the owner
  sees a typed `observer_failed` error naming the observer, and recovery still starts. Trade-off
  accepted: a missing owner-facing item is worse (P1, P5).
- [Observer cost] → called per transition only; no I/O allowed.
- [Receipt insert moved after the writes] → same transaction; the statement fault matrix covers the
  new order.
- [Older 1.0 clients] → keep their drop rule and could lose an equal-`seq` derived row; none are
  released.

## Migration Plan

One store migration, v4: `receipts.seq` with the watermark backfill (D2) and the empty
`deleted_keys` table (D1a); a `store-v4.sql` released-schema fixture (the v3 fixture migrated), a
migration test from the real v3 fixture covering both, protocol minor 1.1.

- v4 was never released: `main` is at store v3, and only this change's branch ever ran v4. Earlier
  revisions of this branch edited v4 in place and then added a v5; both are collapsed here into one
  v4 (review round 2, findings 1 and 4). That is safe because no released database can be at v4 or
  v5, so no one holds a ledger row with the old checksums. A database created by an earlier revision
  of this branch is refused with `migration_checksum_mismatch` (C1 INV-STORE-009) and must be
  recreated; that is development data only.
- `deleted_keys` starts empty, and it can: the delete op is introduced by this same change, so no
  database before v4 has a deleted row or record whose old version would need fencing.
- Rollback: revert the change; v4 is additive, but a v4 database is refused by an older binary
  (`schema_too_new`, C1 INV-STORE-009) — acceptable before any release.

## Open Questions

1. Resolved (review Task B): change-event images are deep-frozen before delivery, so subscribers
   share one immutable committed image; cost is one walk over each event's row (not measured as a
   concern at single-user rates).
2. C10 may want observers to see the command's actor; not added (YAGNI) until C10 asks.
