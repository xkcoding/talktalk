# Design: core-store-outbox

## Context

See `proposal.md` (Why). The architecture is fixed by `docs/architecture/overview.md` §2.2 (one
transaction for state + audit + receipts + outbox), §8 (crash table, recovery, idempotency keys)
and §12.4 (state tables instead of event sourcing; own outbox instead of a workflow engine). ADR
0001 §4 fixes `bun:sqlite`; ADR 0003 §2.4 fixes injected time and ids, `retry: 0`, `--randomize`,
no wall clock or sleeps in tests, and the invariant registry. The core is single-user and
single-process (vision P6, §3), so write throughput is small and correctness dominates.

This change must not know any domain: tasks, approvals, mandates and their effect executors belong
to C9–C13. It offers a commit pipeline, an outbox and a recovery skeleton that those modules plug
into.

## Goals / Non-Goals

**Goals:** the store contract of `specs/core-store/spec.md`; interfaces narrow enough that C5, C7,
C9–C13 can build on them without touching `store/`; a test seam that can crash the pipeline at
every statement.

**Non-Goals:** domain tables or executors; transport sockets (C5); secret detection rules (C3);
audit compaction or scheduled backups (overview §12.1 Q15).

## Decisions

### D1. Current-state tables + audit log + receipts + outbox, one transaction

The handler is pure: `decide(loadedRows, command) -> { changes[], audit[], effects[], supersede[],
timers[], result }`. The store wraps it: insert receipt → load rows with versions → decide → CAS
updates → audit inserts → outbox inserts → `COMMIT`; publish and wake workers afterwards.
- Alternative: event log as source of truth with rebuilt projections — rejected by the owner (RA2,
  overview §12.4): more machinery and a projection-drift bug class, and U1–U5 need no time travel.
- Alternative: a separate queue (file, second DB) — rejected: two commits cannot be atomic.
- Source: overview §2.2, §12.4; T3Code pattern (`docs/research/README.md`, t3code row).

### D2. One writer connection, WAL, `BEGIN IMMEDIATE`, full fsync

`PRAGMA journal_mode = WAL`, `synchronous = FULL`, `fullfsync = ON`, `checkpoint_fullfsync = ON`,
`foreign_keys = ON`; write transactions via `db.transaction(fn).immediate(...)`. A lock file plus
`BEGIN IMMEDIATE` makes a second writer fail fast (`store_locked`). Readers (snapshots) use separate
read-only connections.
- Why full durability: in WAL mode with `synchronous = NORMAL` "a transaction committed in WAL mode
  might roll back following a power loss or system crash" (https://sqlite.org/pragma.html#pragma_synchronous).
  If an `in_flight` mark rolled back after the agent turn started, recovery would see `claimed`
  and the row could run again — a duplicate `once` effect (vision P5). On macOS, `fsync()` does
  not flush the drive cache; `fullfsync` makes SQLite use `F_FULLFSYNC`
  (https://sqlite.org/pragma.html#pragma_fullfsync).
- Alternative: `synchronous = NORMAL` (Bun's docs suggest it for speed,
  https://bun.sh/docs/api/sqlite) — rejected for the reason above. Cost: a few ms per commit, at a
  single user's command rate.
- Sources: `bun:sqlite` transaction variants `.immediate()` (Bun docs, `docs/runtime/sqlite.mdx`);
  https://sqlite.org/wal.html; https://sqlite.org/lang_transaction.html; overview §2.2 "Single writer".

### D3. Migrations namespaced per module

Each module registers `{ namespace, migrations: [{ version, sql | fn }] }` from its own directory;
the store records `(namespace, version, checksum, appliedAt)`. Namespaces apply in registration
order (store first), each migration in its own transaction. A backup (`VACUUM INTO` a sibling file
in the control directory) is taken once before the first pending migration.
- Alternative: one central migration list in `store/` — rejected: every domain change would edit
  a file owned by C1, which breaks the path-ownership rule of overview §11.2 and creates merge
  hot spots between parallel lanes.
- Alternative: `PRAGMA user_version` only — rejected: one integer cannot express several modules.
- Checksum mismatch and newer-than-binary schemas refuse to open (no automatic repair, P5 honesty).

### D4. Outbox claim: CAS + epoch + lease; `in_flight` is CAS on the epoch

```
claim:     UPDATE outbox SET status='claimed', claimEpoch=claimEpoch+1, leaseUntil=?
           WHERE id=? AND status='pending' AND <no earlier active row on serialKey>
in_flight: (send gate, D5)  UPDATE outbox SET status='in_flight'
           WHERE id=? AND status='claimed' AND claimEpoch=?
result:    command effect.completed|failed|ambiguous {outboxId, claimEpoch}
           accepted only if status='in_flight' AND claimEpoch matches
```
The executor runs only after the `in_flight` commit returns, so "unknown" is detectable (overview
§2.2). Leases are stored as wall-clock deadlines (they must survive restart); a clock jump can only
expire a lease early, which is safe because `in_flight` requires the current epoch.
- Alternative: in-memory worker locks — rejected: lost on crash, invisible to recovery.
- Source: overview §2.2 "Claim with CAS and epoch", RC3; multica CAS + claim recovery
  (`docs/research/README.md`).

### D5. Send gate through registered precondition kinds

A precondition is `{ kind, ref, expected }`; modules register `kind -> (tx, ref, expected) => ok |
mismatch(detail)` (e.g. C11 `attempt.current`, C9 `mandate.version`, C13 `agentRequest.open`).
The gate runs inside the `in_flight` transaction. Unknown kind → `superseded(precondition_unknown_kind)`.
- The protocol's send-gate shape (C0 design D18, overview §2.2)
  `{controlVersion, attemptGeneration, mandateVersion, approvalState?, questionState?, requestKey?}`
  is recorded as kinds registered by their owners: `attempt.current` (C11: `controlVersion` +
  `attemptGeneration`), `mandate.version` (C9), `agentRequest.open` / approval state (C13, with
  `requestKey`), `question.state` (C13). The task row `version` is never a precondition.
- Alternative: hard-coding those fields in the store — rejected: it would make C1 know domain
  tables; the kinds carry exactly the same fields.
- Alternative: check only at enqueue — rejected: the gap between decide and send is exactly where
  cancel and supersede races live (RC3).

### D6. Serial keys and supersede

Claimability query excludes rows whose `serialKey` has an earlier row (by `createdSeq`) in
`pending | claimed | in_flight`. `supersede(serialKey, reason)` inside a handler marks `pending |
claimed` rows of that key `superseded` before the handler's own new effects are inserted, so a
cancel's interrupt lands after any `in_flight` send (overview §2.6.3 "Cancel vs. send").
- Alternative: per-key in-memory mutex — rejected: lost on restart and invisible to tests.

### D7. Effect classes, result kinds, deadlines

Registration: `{ type, class, deadlineMs, retry?, probe?, onUnknown? }`. Results are `completed |
failed | ambiguous`; `ambiguous` and deadline expiry share the crash path. Deadline expiry raises
the epoch so a late result is stale; the late result is stored as row evidence (the owner sees it
on the unknown item) but changes nothing.
- Alternative: two kinds only (ok/error) — rejected: a network timeout on `git push` would be read
  as "failed" and invite a retry that is not known to be safe.
- Alternative: accept a late result as a confirmed fact — rejected for v1: it would make timed-out
  rows resolve silently; the owner decides with the evidence attached.
- Source: overview §2.2 class table, §8.1, §12.1 Q8 (probe "not done" never re-arms).

### D8. Unknown resolution

`unknown -> done | failed` only via `effect.resolve` with actor `owner`, or via a registered
resolver presenting a confirmed fact (e.g. C11/C13 resolve an agent send when the lane journal
holds the agent's response or `serverRequest/resolved` for that request). `unknown -> pending` does
not exist in the transition table, so no code path can resend.
- Source: INV-OUTBOX-002; vision P5; overview §8.2 "Probe rule".

### D9. Durable timers and leases live in the store

`timers(id, subject, dueAt, armed)` and `leases(name, holder, epoch, until)`; the Scheduler port
drives in-process firing from monotonic durations; restart re-arms from `dueAt`. Firing is a
`timer.fired` command keyed by timer id, so receipts make it once-only.
- Alternative: in-memory timers — rejected: approval expiry, quiescence samples and finalize locks
  must survive restart (overview §8.2 "re-arm timers from persisted deadlines").

### D10. Seeded interleaving scheduler for model-based tests

The fake Scheduler holds a ready set; each step a seeded Random picks the next step. Combined with
fast-check (ADR 0003 §2.4) this explores interleavings of commands, claims, results, crashes and
restarts deterministically; failures print the seed.
- Alternative: real concurrency with timing — rejected: nondeterministic, banned by the
  `talktalk/test-determinism` rule.

### D11. Secret persist filter is a hook, not a dependency on C3

The store calls registered `PersistFilter`s on every string field it writes. C3 registers its
pattern + exact-value matcher when modules are wired (C16). Tests use a fake filter.
- Alternative: depend on C3 — rejected: C1 and C3 are in the same batch (1.1) and must not depend
  on each other (overview §11 principle).
- Refuse rather than redact: payloads must hold refs; a secret reaching the store is a bug to
  surface, not to hide.

### D12. Fault injection and real crashes

A statement hook in the commit pipeline (test-only construction parameter) throws or calls
`process.kill(process.pid, "SIGKILL")` after statement N. In-process faults cover rollback; a child
`bun` process killed at statement N covers real durability on a real file in the temp HOME (the
isolation preload applies to children).

### D13. Read-only mode

Commit failures other than rejections and `SQLITE_BUSY` set health `read_only`; workers stop
claiming; reads continue; the health state is published so C4 can show a banner (overview §8.5
"Disk full"). Leaving read-only mode requires a successful probe write by an owner command or a
restart.

## Interfaces provided (consumed by other capabilities)

| Interface | Consumers |
|---|---|
| Kernel ports + fakes + seeded scheduler | all core modules, C11 model tests |
| `registerMigrations(namespace, list)`, `registerEntity(table descriptor)` | C9–C13, later slices |
| `commit(command, handler)` returning the receipted result | C5 command ingress, every module |
| Handler output: changes, audit (with decider), effects `{type, payload refs, dedupeKey, serialKey?, preconditions[]}`, `supersede(serialKey, reason)`, timers arm/disarm, lease acquire/release | C9–C13 |
| `registerEffect({type, class, deadlineMs, retry?, probe?, onUnknown?})`, executor registration | C7, C8, C10, C11, C12, C13 |
| `registerPrecondition(kind, check)`, `registerResolver(type, factCheck)` | C9, C11, C13 |
| `snapshot(topics) -> {asOf, seq, rows}`, `subscribe(topics)` change stream | C5 |
| `registerRecoveryHook(name, order, fn)` | C7, C11, C12 |
| `registerPersistFilter(fn)` | C3 |
| Store health `{ok | read_only}` | C5, C4 |

## Interfaces consumed

- From C0 `protocol`: entity/state enums and transition tables (rows store `state`/`reason` from
  them), id formats, typed error codes (`command_id_conflict`, `stale_version`, `stale_claim_epoch`,
  `store_locked`, `store_corrupt`, `migration_checksum_mismatch`, `schema_too_new`,
  `migration_failed`, `missing_decider`, `secret_in_payload`, `store_unavailable`, `not_permitted`
  — C0 to add any that are missing), the invariant registry.

## Risks / Trade-offs

- [Full fsync adds commit latency] → acceptable for a single user; measured at step 06, not
  estimated here.
- [A module registers a precondition check that is too broad, superseding legitimate sends] →
  each consumer's spec states its kinds; C11 design D2 narrows dispatch's fence on purpose.
- [Lease deadlines use wall time] → a forward jump only expires leases early, which epoch fencing
  makes safe; a backward jump delays recovery of a dead claim until restart, which expires all.
- [Persist filter only as good as C3's rules] → exact-value matching for injected secrets plus
  patterns; refs-only payload schemas reduce exposure.
- [`VACUUM INTO` backup doubles disk use briefly] → taken only before migrations.

## Migration Plan

First schema: namespace `store` version 1 (receipts, audit, outbox, timers, leases,
schema_migrations). No existing data. Rollback of a release = run the previous binary, which
refuses a newer schema; the pre-migration backup is the owner's restore point.
