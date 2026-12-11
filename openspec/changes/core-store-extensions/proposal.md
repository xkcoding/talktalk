# Proposal: core-store-extensions (patch to `core-store` and `protocol`)

- **Stage:** 06 (build prototype, in progress since 2026-12-10, `docs/process/stages.md`). This is a
  patch change the owner approved so that two batch 1.2 changes can resume; it merges before them.
- **Serves:** `docs/product/vision.md` P5 (honest durability: every owner-facing item and every
  receipt is written in the same transaction as the state it describes), P8 (quality by mechanism:
  the "every needs-owner state has an item" rule becomes a structural hook instead of a call each
  origin must remember; narrow, typed interfaces), P1 (state is pushed: a client never loses a
  committed row and never has to poll to repair its view), P3 (explicit scope: observer writes are
  validated and audited exactly like a command's, no new authority), P6 (lean core: extend the one
  store instead of a second table framework). Through its consumers: U1 and U2 (C5 `core-transport`
  cites P1, P3, P5, P6, P8, U1/U2; C10 `attention-notifications` cites P1, P3, P5, P9, U1, U2, U5).
- **Architecture:** `docs/architecture/overview.md` §2.2 (one transaction for state, audit, receipts,
  outbox), §2.11 (notification candidates emitted per transition), §2.14 (snapshot + change stream);
  archived change `openspec/changes/archive/2026-12-10-core-store-outbox/` (C1);
  `openspec/changes/core-transport/design.md` "Snapshot/live handoff" and "Dependency interfaces";
  `openspec/changes/attention-notifications/design.md` D1, D4, "Interfaces consumed".

## Why

C5 (`core-transport`) and C10 (`attention-notifications`) are blocked: their designs depend on store
and protocol interfaces that the merged C1 store and C0 protocol client do not have. The coordinator
checked each gap against `origin/main` 42ab2d3:

1. `Change` (`apps/core/src/store/types.ts`) has only `insert`/`update`; the change stream has no
   delete tombstone. C5 needs explicit tombstones and snapshot-replacement semantics.
2. `CommitOutcome` has no receipt `seq`/`at`; the protocol's `result` frame requires
   `receipt: {commandId, seq, at, duplicate}`, and a duplicate must return the original `seq`/`at`.
3. `Registry.registerEntity` accepts only protocol `EntityId`s, so module-owned tables (C10
   `attention_items`, `notification_candidates`; C5 helper-registration verifiers) cannot be written
   inside `commit()` or published on the change stream.
4. There is no transition observer. C10 D1 requires a hook that, for every state-row transition in
   `commit()`, may add writes to the same transaction.
5. The protocol client store (`packages/protocol/src/client/store.ts`) drops every `changed` frame
   with `seq <= current`. If two frames carry the same `seq` (C5's design treats `seq` as a
   per-transaction watermark and allows derived rows such as the `needs_you` counter), the second row
   is silently lost.

Impact if not fixed: C5 cannot implement removals or receipts, C10 cannot guarantee "a needs-owner
state cannot exist without an item" (its central invariant INV-ATTN-001), and a shell could show a
view that is missing a committed row until the next reconnect.

## Current workflow and baseline

There is no running core yet. The baseline is the merged code: C1's store publishes one event per
audit row (insert/update only), returns `{ok, value, duplicate}` without a receipt sequence, and
rejects non-protocol entities; C0's client drops equal-`seq` frames
(`packages/protocol/test/client-store.test.ts` "duplicate seq is dropped"). Today's coordinator
workflow this supports is the one C1 and C5 already measured: 637 scheduled status wakeups and 55
owner progress asks (`B:statusPolls`), which an event-driven shell must replace without losing rows.

## What Changes

- **Delete with tombstones:** a `delete` change (version CAS, audited, observers see `to: null`); the
  change stream emits `kind: "deleted"` tombstones; snapshots omit deleted rows.
- **Commit receipts:** `CommitOutcome` carries `receipt: {seq, at}` for every receipted outcome; the
  receipt row stores them (store migration v4), so a duplicate returns the original values.
- **Module record kinds:** `registry.registerRecordKind({kind: "<namespace>.<name>", table, topic?})`
  plus `Writes.records` (`insert | update | delete`, version CAS, one audit row each, persist-filtered)
  and `ctx.record()/records()`; rows with a topic appear in snapshots and on the change stream.
- **Transition observers:** `registry.registerTransitionObserver(name, observer)`; called inside the
  transaction for every state-row insert, delete, and state or reason change; returned writes are
  validated, filtered and applied in the same transaction; a throwing or refused observer aborts the
  commit (`observer_failed`); bounded to three observer rounds.
- **Change identity:** the protocol `changed` frame gains optional `op` and `rowVersion`; the client
  deduplicates by `(seq, entity, id, rowVersion, op)` and never drops a distinct row that shares a
  `seq`. Protocol minor version 1.0 → 1.1.
- **Committed view:** documented and tested composition of the existing synchronous `snapshot()` and
  `subscribe()` that C5 uses as `openCommittedView(topics)`; no new store method.

## Capabilities

### Modified Capabilities

- `core-store`: commit receipts, delete tombstones, snapshot/change stream contents, module record
  kinds, transition observers.
- `protocol`: change stream identity and deduplication; receipt sequence semantics.

### New Capabilities

None.

## Scope and non-goals

- In scope: the five gaps above and the committed-view analysis, in `apps/core/src/store/**` and
  `packages/protocol/src/**` (client store, `changed` schema, version, invariant registry).
- Non-goals: anything under `apps/core/src/transport/**` or `apps/core/src/attention/**` (C5/C10 own
  them); the transport's buffering and resnapshot limits; a durable replay API (`sinceSeq`) — C5
  rejects it; event sourcing; a generic query language for records; changing the audit sequence
  model (one audit row per transition stays).

## Guardrails and human review points

- No new authority: observer and record writes pass the same validation, version CAS, decider rule,
  persist filters and audit as a command's own writes. Observers cannot bypass the send gate (their
  effects are ordinary outbox rows).
- Fail closed: a throwing observer, refused observer writes, or an observer loop abort the whole
  transaction with a typed error; nothing is written or published. Recovery keeps its existing
  guarantee that a faulty module hook cannot stop start-up.
- The protocol-entity path is unchanged: `changes` still require a protocol entity and its
  transition table; record kinds cannot use protocol entity names.
- Human review: the lead reviews the interface table in `design.md` with the C5 and C10 owners before
  they resume (task 8.2 `manual:`).

## Success criteria

- Every scenario in the two spec deltas has a passing test; each gap has a test that failed on the
  pre-change code (quoted in the PR).
- `openspec validate --all --strict` and `bun run check` are green.

## Security considerations

- Record rows and observer writes are persist-filtered before anything is written (INV-CRED-001):
  a credential value in a record's fields or in an observer's writes refuses the commit and names the
  field path only.
- Record kinds without a topic (C5 helper verifiers) are never in a snapshot or on the change stream.
- Receipt `seq`/`at` are integers and timestamps; they carry no payload.

## Risks and dependencies

- Depends on the merged C0 (`protocol-states-and-wire`) and C1 (`core-store-outbox`).
- Observer cost inside every commit: observers run only on transitions; C10 benchmarks its own
  observer (C10 task 2.4).
- Store migration v4 alters `receipts`; covered by the released-schema fixture runner (a v4 fixture
  is added).
- Protocol minor bump: older clients ignore the new optional fields and keep the old drop rule; no
  released client exists, so no compatibility window is needed.
