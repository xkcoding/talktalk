# Proposal: core-store-outbox (C1, capability `core-store`)

- **Stage:** 05 (acceptance criteria). No product code until the owner signs step 05 (AGENTS.md R1).
- **Serves:** `docs/product/vision.md` P5 (honest durability: persist intent before side effects; an
  unknown outcome never authorizes an automatic retry), P8 (quality by mechanism: explicit state
  machines, narrow interfaces), P1 (state is pushed, never polled), P6 (lean core: own outbox in
  SQLite, no workflow engine), U1 and U2 (every dispatch, approval answer, push and notification is
  an outbox effect), D-013 (TypeScript core on Bun, `bun:sqlite`).
- **Architecture:** `docs/architecture/overview.md` §2.2, §3 (T9–T11), §8.1–8.3, §10.1, §10.2 (C1
  row), §11.2 (C1, batch 1.1), §12.4 ("State durability", "Workflow engine"); ADR 0001 §4 ("State");
  ADR 0003 §2.4 (injected Clock / Scheduler / Random / IdGen, invariant registry, determinism).

## Why

Every Slice 1 guarantee the owner relies on — a command is processed once, an approval answer
reaches only the request it was meant for, a cancelled lane receives nothing more, and an agent turn
whose outcome is unknown is never silently started again — rests on one storage contract. Today
none of this is durable: dispatch supervision lives inside one interactive Claude Code session
(`docs/product/current-state.md` §2, "Supervision is tied to one interactive session"; behaviour
when that session ends is unmeasured), and the coordinator re-reads state by polling: 637
scheduled status wakeups plus 55 owner progress asks over 100 lanes
(`B:statusPolls.scheduledStatusCommands`, `B:statusPolls.manualPolls`). This change builds the
store every other Slice 1 capability writes through, so state can be pushed to the shell after
commit and survive any crash.

## What Changes

- **Kernel ports** (`apps/core/src/kernel/`): Clock (wall + monotonic), Scheduler, Random, IdGen,
  with deterministic fakes, plus a seeded interleaving scheduler that model-based tests use to
  explore orderings (needed by INV-DISPATCH-003 in C11).
- **Store** (`apps/core/src/store/`): one `bun:sqlite` writer connection in WAL mode with full
  durability, integrity check at open, forward-only migrations namespaced per module with
  checksums and a pre-migration backup.
- **`commit()`**: one `BEGIN IMMEDIATE` transaction per command that writes receipt, version-CAS
  state rows, audit rows and outbox rows together; publish and worker wake-up only after commit.
- **Receipts**: a duplicate `commandId` returns the original result; a reused `commandId` with a
  different payload is rejected.
- **Append-only audit log** with a gapless sequence and a mandatory decider.
- **Outbox**: claim by CAS with claim epoch and lease; serial keys; a send gate that re-checks
  registered preconditions in the transaction that marks a row `in_flight`; effect classes
  (`idempotent`, `probeable`, `once`); result kinds `completed` / `failed` / `ambiguous`; `unknown`
  resolved only by an owner command or a confirmed fact.
- **Durable timers** (T10) re-armed after restart.
- **Recovery skeleton** (`recovery.run`, T11): integrity, migrate, expire claims and DB leases,
  apply class rules to `in_flight` rows, re-arm timers, then call module recovery hooks in a fixed
  order.
- **Snapshot reads and change stream** for the transport (C5): rows + audit `seq` from one read
  transaction; changed rows published in `seq` order after commit.
- **Store health**: commit failure (disk full, I/O) yields a typed error and read-only mode.

## Capabilities

### New Capabilities

- `core-store`: durable command processing for the core — kernel ports, single-writer SQLite store
  with migrations, the one-transaction commit (receipts, CAS state rows, audit log, outbox),
  outbox claiming, serial keys, send gate, effect classes, unknown outcomes, durable timers, DB
  leases, snapshot/change stream, and restart recovery.

### Modified Capabilities

None (no specs exist yet).

## Impact

- **Owned paths:** `apps/core/src/kernel/**`, `apps/core/src/store/**` (tests colocated as
  `*.test.ts` inside them). Coordination item for the lead: the test-root guard
  (`packages/testkit/test/test-roots.test.ts`) requires `apps/core/bunfig.toml` once `apps/core`
  holds tests; this change proposes to create it (one `preload` line) so that C2/C3 do not race on it.
- **Depends on:** C0 `protocol` (state enums and transition tables, ids, typed error codes,
  invariant registry seed). Consumed by C5, C7, C9, C10, C11, C12, C13 and every later change.
- **No new third-party dependency** (`bun:sqlite` ships with Bun).

## Current workflow and baseline

Per `docs/product/current-state.md` §2: the dispatch skill keeps lane state in a chat session and
herdr; progress is read by polling (`B:statusPolls.allStatusChecksPerLane` = 6.92 checks per lane);
cleanup drifts (`B:lanes.herdr.worktreeCreateOk` 119 vs `worktreeRemoveOk` 115,
`B:lanes.liveWorktreesAtRunTime` 10). No record says whether a relayed answer reached its lane
(current-state §3, "Answers that reached the wrong lane or never reached it": TM).

## Scope and non-goals

- In scope: the storage and effect-execution contract above, generic over effect types.
- Non-goals: any domain table or effect executor (each owning change registers its own); event
  sourcing or rebuild-from-log (overview §12.4, RA2); a workflow engine; multi-writer or
  multi-process write access; backup scheduling beyond the pre-migration copy (overview §12.1 Q15);
  audit or journal compaction (Q15: keep all in v1); the transport sockets (C5).

## Guardrails and human review points

- No automatic decision in this change widens anything: re-running an effect is allowed only for
  effect types whose owning module declared them `idempotent`; an undeclared class is `once`.
- Every `unknown` row is surfaced to its owning module, which raises an owner-facing item (C10);
  only the owner, or a probe returning a confirmed fact, resolves it.
- The store never repairs, deletes or downgrades a database by itself; a failed integrity check,
  checksum mismatch or newer schema stops the core with a typed error for the owner.
- Human review: `manual:` tasks in `tasks.md` have the lead check the crash-matrix report and the
  coordination items before the change is marked done.

## Success criteria

The acceptance metrics requirement in `specs/core-store/spec.md` holds: zero partial commits under
fault injection at every statement, zero re-executions of `once` effects across seeded crash runs,
zero double claims and zero accepted stale-epoch results across generated sequences, and zero
effects sent after their preconditions changed.

## Security considerations

- Outbox payloads and audit rows carry refs only; a persist filter registered by C3 refuses any
  write that contains a secret (INV-CRED-001). The DB lives in the control directory, which no lane
  can read (overview §2.6.2, INV-SEC-001, owned by C7).
- Full durability (`synchronous = FULL`, `fullfsync`) so that an `in_flight` mark cannot be lost to
  a power failure after the effect ran, which would otherwise allow a duplicate `once` effect.

## Risks and dependencies

- C0's tables and error codes must land first; new invariant ids introduced here
  (INV-STORE-008…011, INV-OUTBOX-005…007) need a C0 registry follow-up before their tests merge.
- Full fsync costs commit latency; acceptable for a single-user command rate (design.md D2).
- Correctness of the send gate depends on owning modules registering precise precondition kinds;
  an unregistered kind fails closed (the effect is superseded, never sent).
