# store — durable command processing (change `core-store-outbox`, capability `core-store`)

One SQLite writer, one transaction per command (receipt + state rows + audit + outbox), effects
executed from the outbox with claim fencing, a send gate, serial keys and class-based crash rules.
Modules plug in through a `Registry`; none of them edits `store/`. Kernel ports live in
`../kernel/` (`ports.ts`, `fakes.ts`, `interleave.ts`).

Paths below are relative to `apps/core/src/`. There is no barrel file: import from the module.

## Start sequence

```ts
import { systemPorts } from "../kernel/ports.ts";
import { startStore } from "./store/recovery.ts";
import { Registry } from "./store/registry.ts";
import { OutboxWorker } from "./store/worker.ts";

const registry = new Registry();
registerDispatch(registry); // each module registers itself (C16 wires the modules)
const store = await startStore({ path: `${controlDir}/core.db`, registry, ports: systemPorts() });
new OutboxWorker(store, { id: "worker-1" }).start();
```

`startStore` = `Store.open` (writer lock, integrity check, durability pragmas read back,
migrations) + `runRecovery` (boot id, expire claims and leases of the previous process, class
rules for `in_flight` rows one row per transaction, re-arm timers, module recovery hooks). Open
failures throw a `StoreError` (`store_locked`, `store_corrupt`, `store_misconfigured`,
`migration_checksum_mismatch`, `schema_too_new`, `migration_failed`); integrity and the schema
ledger are checked on a read-only connection before anything writes, so a refused file (and its
`-wal`) is left byte-for-byte unchanged; the file is never repaired or deleted.

## Kernel ports (`kernel/ports.ts`, `kernel/fakes.ts`, `kernel/interleave.ts`)

`Clock { wallMs(), monotonicMs(), now() }`, `Scheduler { after(ms, cb): Cancel }`, `Random`,
`IdGen { next(), id(prefix) }` (extend the protocol's client shapes). Tests use `fakePorts(seed)`:
time moves only on `ports.time.advance(ms)`, ids repeat per seed; `drive(time, promise)` awaits code
that waits on the Scheduler.

```ts
const ports = fakePorts(42);
ports.scheduler.after(30_000, fire);
ports.time.advance(30_000); // fires exactly now
```

Model-based tests explore orderings with `Interleaver(seed)` and report failures with
`forEachSeed(seeds(n), body)`; the error names `TT_SEED=<n>`, which replays one seed.

## Migrations and entities

```ts
import { entityTableSql } from "./store/schema.ts";

registry.registerMigrations("dispatch", [
  { version: 1, sql: entityTableSql("dispatch_tasks") },
  { version: 2, sql: "CREATE INDEX dispatch_tasks_repo ON dispatch_tasks (json_extract(fields, '$.repoId'));" },
]);
registry.registerEntity({ entity: "task", table: "dispatch_tasks", topic: "tasks" });
```

Versions are 1..n without gaps; an applied migration must never change (checksum). Namespaces
apply after the store's own, in registration order; a backup (`VACUUM INTO <db>.pre-migration-*.bak`)
is taken before the first pending migration. `entity` must be a protocol entity; states and reasons
are checked against `STATES` and every state change goes through the protocol's `transition()`.
Add a dump of each released schema to `store/fixtures/` (see `testing/schema-fixtures.ts`).

## `commit(command, handler)`

```ts
const outcome = await store.commit({ commandId, name: "task.cancel", args: { taskId }, actor: "owner" }, (ctx) => {
  const task = ctx.get("task", taskId);
  if (task === undefined) return { reject: failure("not_found", `no task ${taskId}`) };
  return {
    result: { taskId },
    changes: [
      { op: "update", entity: "task", id: taskId, expectedVersion: task.version, state: "cancelled", decider: "owner" },
    ],
    supersede: [{ serialKey: `attempt:${attemptId}`, reason: "cancelled", decider: "rule:dispatch.cancel" }],
    effects: [
      {
        type: "agent.interrupt",
        payload: { attemptId },
        dedupeKey: `interrupt:${attemptId}`,
        serialKey: `attempt:${attemptId}`,
      },
    ],
    timers: [{ op: "disarm", id: `quiescence:${attemptId}` }],
  };
});
```

- The handler only reads (`ctx.get/list/record/records/outbox/timer/lease`, `ctx.nowMs`,
  `ctx.newId`) and returns a decision; the store writes it in one `BEGIN IMMEDIATE` transaction and
  publishes / wakes workers only after `COMMIT`.
- `outcome` is `{ok: true, value, duplicate, receipt: {seq, at}}` or `{ok: false, error: Failure,
  duplicate, receipt?}`. `receipt.seq` is the highest audit sequence at the end of the command's
  transaction (every change it published has `seq <= receipt.seq`), `at` its commit time; the
  protocol `result` frame's receipt is `{commandId, ...receipt, duplicate}`. A repeated `commandId`
  with the same payload returns the recorded outcome and receipt without running the handler; a
  different payload is `command_id_conflict` (no receipt). Rejections (`{reject}`, `stale_version`,
  `invalid_transition`, `lease_held`, …) are receipted. `toWireError(failure)` (`errors.ts`) gives the
  protocol `ProtocolError` (store code kept in `details.storeCode`).
- Every change, record write, audit entry and supersede needs a `decider` (rule id, `owner`, or
  `code:<path>`); missing → `missing_decider`, nothing written. One audit row per change; `seq` is
  gapless.
- `changes`: `insert` (version 1), `update` with `expectedVersion` (CAS; `fields` merge shallowly;
  `since` moves only when `state` changes) or `delete` with `expectedVersion` (audited `from` the last
  state `to: null`, refs `{op: "delete", version}`; the stream carries a `deleted` tombstone).
  `audit`: extra rows (non-transition records). A row, record or lease is written at most once per
  transaction.
- A transaction that deletes a row or record is refused, nothing written, if it ends with an armed
  timer whose `subject`, a held lease whose `name` or a pending/claimed effect whose `subject` is
  `<id>` or `<entity>:<id>` (`<kind>:<id>`). The check reads the final state after every observer
  round: cleanup anywhere in the transaction counts (disarm, release, supersede, the firing timer
  itself), and so do dependents created or re-armed in it. `conflict` when the decision is at fault,
  `observer_failed` naming the observer otherwise. Use that form for subjects that refer to rows.
- A key inserted again after a delete continues from its last version (store migration v4,
  `deleted_keys`), so an `expectedVersion` from the earlier incarnation fails with `stale_version`.

## Module record kinds

Rows a module owns that are not protocol entities (attention items, notification candidates, helper
verifiers): same transaction, version CAS, one audit row per op (`refs: {op, version}`), persist
filters, and change events plus snapshot rows only when the kind has a topic.

```ts
import { recordTableSql } from "./store/schema.ts";

registry.registerMigrations("attention", [{ version: 1, sql: recordTableSql("attention_items") }]);
registry.registerRecordKind({ kind: "attention.item", table: "attention_items", topic: "attention" });
registry.registerRecordKind({ kind: "transport.helper", table: "transport_helpers" }); // no topic: never published
// in a handler or hook:
return {
  result: null,
  records: [
    {
      op: "insert",
      kind: "attention.item",
      id: itemId,
      fields: { kind: "approval", origin },
      decider: "rule:attention.open",
    },
    {
      op: "update",
      kind: "attention.item",
      id: other,
      expectedVersion: 2,
      fields: { state: "answered" },
      decider: "owner",
    },
    { op: "delete", kind: "transport.helper", id: helperId, expectedVersion: 1, decider: "rule:transport.revoke" },
  ],
};
```

`kind` is `<namespace>.<name>` with a migration namespace the module registered (never `store`);
the record table has `id, version, as_of, fields` and no state machine (keep a status in `fields`).
`fields` may not use `id`, `version` or `asOf`.

## Transition observers

```ts
registry.registerTransitionObserver("attention", (ctx, t) => {
  // t = { entity, id, from, to, fromReason, reason, version, decider, fieldsChanged }
  // from null = insert, to null = delete; react to *entering* a state, not to field updates while in it
  const entered = t.from !== t.to || t.fromReason !== t.reason;
  if (!entered || t.to !== "blocked" || t.reason !== "owner_input") return undefined;
  return {
    records: [
      { op: "insert", kind: "attention.item", id: `blocked:${t.id}`, fields: {}, decider: "rule:attention.open" },
    ],
  };
});
```

- Called inside every store transaction (commands, outbox results and hooks, timers, recovery) for
  every state-row insert, delete, and update that changes `state`, `reason` or a top-level field's
  JSON value (change `store-observer-field-updates`); an update that changes none of them, and record
  writes, are not transitions. `ctx` reads the transaction so far; no I/O, deterministic.
- `t.fieldsChanged` lists the sorted top-level keys whose JSON value changed (added, removed or
  different; nested key order does not count): every key of the inserted fields for an insert, `[]`
  for a delete and for an update with identical fields. An update patch (`FieldPatch`) removes a key
  set to `undefined` (`fields: {pr: undefined}`), and the removed key is listed. `fields.pr.ci` turning green arrives as
  `["pr"]` with `from === to`; read the new value with `ctx.get(t.entity, t.id)`. An observer that
  tests only `t.to` also fires on field updates of a row already in that state; guard as above.
  The transition and its key list are frozen (every observer of a round shares them).
- The returned writes are validated and persist-filtered per observer, then one round's writes are
  merged and applied like a single decision (supersede before enqueue), so registration order does
  not change the outcome; all in the same transaction (INV-STORE-012). Their transitions go to the
  observers in the next round; at most `MAX_OBSERVER_ROUNDS` (3) rounds (`apply.ts`).
- Fail closed: a throwing observer, refused or secret-bearing writes, a row changed twice, or
  transitions left after round 3 abort the commit with `observer_failed`
  (`details: {observer, cause}`; for `observer_depth`, the observers whose row changes in round 3
  made the transitions left over); nothing is written, receipted or published. In recovery the row
  then takes its class rule without its module hook (audited, unattended marker), as it does for any
  other refusal while applying the hook's writes (e.g. deletion safety's `conflict`); only
  `store_unavailable` and `store_busy` stop recovery.
- `effects`: `{type, payload (refs only), dedupeKey, serialKey?, preconditions?, subject?, id?}`.
- `supersede`: marks `pending | claimed` rows of the key `superseded` before this decision's own
  effects are inserted; `in_flight` rows finish under their class rules.
- `timers`: `arm {id, kind, subject, dueAt}` / `disarm {id}`. Each arm is a new generation; a
  timer fires once per (id, generation), only when due (`timer.fired`, command id derived from both),
  also after downtime or after the store left read-only mode.
- `leases`: `acquire {name, holder, ttlMs}` (epoch + 1; `lease_held` while held) /
  `release {name, epoch}` (`stale_lease_epoch` for an old epoch). Recovery expires leases of a
  previous boot and raises their epoch; read with `ctx.lease(name)` to fence an operation.

## Effects

```ts
registry.registerEffect({
  type: "git.push",
  class: "probeable", // idempotent | probeable | once; an unregistered type is `once`
  deadlineMs: 120_000,
  probe: {
    run: async (effect) =>
      (await remoteSha(effect.payload)) === expected
        ? { kind: "confirmed", ref: "origin/main=abc" }
        : { kind: "not_confirmed" },
    maxErrors: 3,
    backoffMs: 5_000,
  },
  onUnknown: (ctx, row) => ({
    audit: [{ entity: "attention", id: `unknown:${row.id}`, to: "open", decider: "rule:verify.unknown" }],
  }),
  onResult: (ctx, row, result) => ({}), // interpret completed / failed in the same transaction
});
registry.registerExecutor("git.push", async (effect) => ({ kind: "completed", value: { sha } })); // or failed | ambiguous
```

- The executor runs only after the row's `in_flight` mark committed. Results are commands keyed by
  `(outboxId, claimEpoch)`; a stale epoch is `stale_claim_epoch`, audited, kept as row evidence.
- Module hooks run guarded: a hook that throws, or whose writes fail validation or a persist
  filter, is not applied. A refused `onResult` sends the row to `unknown` with its `onUnknown` hook
  (reason `result_hook_refused`, the result kept on the row); a refused `onUnknown` still makes the
  row `unknown`, without the hook (audited as `code:store.outbox.hook_refused`).
- The worker never leaves a row in flight unattended: a result (or probe verdict) a persist filter
  refuses is recorded with its kind only; any other non-transient refusal makes the row `unknown`
  via `effect.unrecordable` (audited, no hooks); busy or read-only results are retried after a
  backoff. Only `stale_claim_epoch` means the row moved on. A deadline applies even while the
  executor hangs. Unexpected errors of background work are listed in `worker.failures`.
- **Unknown without a hook still reaches the owner, durably.** Every row that becomes `unknown`
  without its `onUnknown` having run (no hook registered, a hook that threw or was refused,
  `effect.unrecordable`, recovery's fallback) gets an unattended marker `{id, type, subject, code}`
  (refs only, no payload values) in the same transaction (table `unattended`, store migration v3).
  Markers are delivered at least once to every `registry.registerUnknownFallback(fn)` observer: all
  open markers when the observer registers or the store opens (so an observer registered after
  `startStore()` sees the ones recovery produced) and each new one after its commit. A marker stays
  until the owning module, having raised its owner-facing item, commits
  `store.acknowledgeUnattended(commandId, actor, effectId)`; a crash before that delivers it again.
  `store.snapshot(["outbox"]).unattended` lists the open markers, and the row change is published on
  the `outbox` topic:

```ts
registry.registerUnknownFallback(async ({ id, type, subject, code }) => {
  await raiseUnknownItem(id, type, subject, code); // C10: idempotent per effect id
  await store.acknowledgeUnattended(newCommandId(), "module:attention", id);
});
const { unattended } = store.snapshot(["outbox"]); // a reconnecting client recovers them
store.subscribe(["outbox"], (event) => event.kind === "outbox" && show(event.outbox));
```

- `ambiguous`, a deadline expiry and a crash with the row `in_flight` share one rule: `idempotent`
  re-runs (bounded by `retry.maxAttempts`, default 3), `probeable` runs its probe (`confirmed` →
  `done`, otherwise `unknown`), `once` becomes `unknown` and `onUnknown` runs in that transaction.
- Only `idempotent` types may declare `retry: {maxAttempts, backoffMs}` (re-run after `failed`).
- `unknown` never returns to `pending`. It leaves only by `store.resolveEffect(commandId, "owner",
  outboxId, "done" | "failed")` or `store.presentFact(commandId, actor, outboxId, fact)` with a
  registered resolver (or a later probe that confirms the effect):

```ts
registry.registerResolver("agent.answer", (ctx, row, fact) =>
  isAckFor(fact, row) ? { confirmed: true, outcome: "done", ref: `journal:${fact.offset}` } : { confirmed: false },
);
```

## Send gate

```ts
registry.registerPrecondition("attempt.current", (ctx, ref, expected) => {
  const attempt = ctx.get("task", ref);
  return isCurrent(attempt, expected) ? { ok: true } : { ok: false, detail: "superseded by generation 2" };
});
// enqueue with: preconditions: [{ kind: "attempt.current", ref: taskId, expected: { controlVersion, attemptGeneration } }]
```

Checked in the transaction that marks the row `in_flight`; a mismatch supersedes the row
(`precondition_failed`), an unregistered kind fails closed (`precondition_unknown_kind`); the
executor is never called. Use the protocol's `SendPreconditions` fields; never the task row `version`.

## Snapshot, change stream, audit trail, health

```ts
const unsubscribe = store.subscribe(["tasks"], (event) => event.kind === "row" && push(event.seq, event.row)); // after commit, seq order
const { asOf, seq, rows, records } = store.snapshot(["tasks"]); // one read transaction
const trail = store.auditTrail("task", taskId);
store.onHealth((health) => banner(health)); // "ok" | "read_only"
```

A client applies the snapshot, then live changes with `seq` above it. Events (each with `seq` of
its own audit row and `topic`) are `kind: "row"` (a state row inserted or updated, with `op`),
`kind: "record"` (a record of a topic kind, with `op`), `kind: "deleted"` (tombstone: `entity` or
record kind, `id`, the removed row's last `version`) or `kind: "outbox"` (topic `outbox`: an outbox
status change the store decided and audited, such as `unknown`, `superseded`, a retry or a probe
round). Row images are read inside the transaction that made the change and deep-frozen before
delivery (subscribers share them). Change identity for the
wire (`changed{op, rowVersion}`, protocol 1.1): `(seq, entity, id, version, op)`. After recovery
`seq >= 1` (the boot audit row).

**Committed view** (C5's `openCommittedView`): call `subscribe()` and `snapshot()` in the same
synchronous turn and drop events with `seq <= snapshot.seq`. Commits run their transaction
synchronously and publish in the same continuation, in seq order (also after busy retries and
nested commits), so none can fall between the two calls; a view opened from a subscriber while a
commit is being delivered already contains it (`committed-view.test.ts`, `publication-order.test.ts`).

````ts
let cut = Number.POSITIVE_INFINITY;
const close = store.subscribe(topics, (event) => event.seq > cut && onEvent(event));
const snapshot = store.snapshot(topics); // same synchronous turn, no await in between
cut = snapshot.seq;
``` A commit failure other than a refusal or `SQLITE_BUSY` returns
`store_unavailable` and switches to `read_only` (no writes, no claims, reads continue); only
`store.leaveReadOnly("owner")` (a probe write that must commit; it re-arms timers and wakes the
workers) or a restart leaves it.
`SQLITE_BUSY` is retried with bounded backoff inside the store.

## Recovery hooks, timer handlers, persist filters

```ts
registry.registerRecoveryHook("lanes", 10, async ({ bootId, commit }) => reconnectLaneHosts(bootId, commit));
registry.registerTimerHandler("approval.expiry", (ctx, timer) => expireApproval(ctx, timer.subject));
registry.registerPersistFilter((value) => secretMatcher.matches(value)); // C3
````

Recovery hooks run after the store's own steps, ordered by `order` then name. `onUnknown` hooks
called by recovery see the writes of the rows before them and are validated and filtered like a
command; a refused hook leaves its row `unknown` without the hook (audited). A persist filter sees
every string the store writes; a match refuses the write with `secret_in_payload` naming the field
path only. Audit rows the store writes itself (refusals, the send gate, recovery) store a filtered
value as `[withheld]` with its field path.

## Tests

`testing/` holds the store's test harness (fixture module, crash child, fault, busy, property and
crash-model suites, acceptance metrics). Test-only construction parameters are `StoreHooks`
(`sql.ts`): statement fault hook, forced `BEGIN` failures, pragma read-back override, and
`volatileForTests` (fsync off) for high-volume logic suites only; durability tests use the default.
`bun test apps/core/src/store/acceptance.test.ts` prints every acceptance count with its target.
