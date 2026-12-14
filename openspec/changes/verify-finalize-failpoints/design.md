# Design: verify-finalize-failpoints

Sources read: `apps/core/src/verify/{sandbox,runner,verify,orchestrator,finalize,lifecycle,final-port,archive,journey,verify-dir}.ts`,
`apps/core/src/verify/finalize-crash.test.ts`, `apps/core/src/verify/lifecycle.test.ts`,
`apps/core/src/adapters/codex/run-plan.ts` (`importInventory`), `apps/core/src/lanes/records.ts`,
`apps/core/src/main.ts`, `apps/core/src/modules.ts`, `apps/core/src/daemon/{serve,module}.ts`,
`knip.jsonc`, `.oxlintrc.json`; C12 `design.md`, `specs/verification/spec.md`, `RUN-PLAN.md`;
C16 `design.md` (D1, D4, D7, "Interfaces consumed"), `specs/slice1-acceptance/spec.md`, `tasks.md`;
C16 lane files `e2e/slice1/failpoints.ts`, `e2e/slice1/journeys/prerequisites.ts`,
`e2e/slice1/real/run.ts` (commit `3531700e`, read-only).

## Context

See proposal.md "Why". Facts the design depends on:

- There is no `Failpoints` port in `apps/core/src`. The only existing crash hook is
  `CrashPoint = (step, when) => void` in `finalize.ts`, invoked after `markInFlight` and before
  `port.run` (`"before"`), and after `port.run` returns and before the receipt commit (`"after"`).
  The `Failpoints` class lives in the C16 lane (`e2e/slice1/failpoints.ts`): `hit(point)` is
  one-shot, calls `process.abort()` for crash points and returns `true` for the condition point
  `archive.inconclusive`.
- `seatbelt()` in `sandbox.ts` spawns `/usr/bin/sandbox-exec` with `detached: true` and then awaits
  `child.exited`; `runChecks` in `runner.ts` only learns of the child through the returned promise and
  the `onExit` callback.
- `lifecycle.ts` builds the port with `finalPort(store, t.place, options(t))` both in `drive` and in the
  probe registered by `registerSteps`; options are per task (`FinalOptions`).
- `final-port.ts` probe, archive step: shortcut on a known `stage.archive`, else `probeArchive`, which
  throws on a mismatch. `finalize.ts` already turns a thrown or empty probe into `not_confirmed` and
  then `unknown`, and `finishStep` in `lifecycle.ts` maps `unknown` at the archive step to
  `outcome_unknown(archive_unconfirmed)`.
- Verification recovery already re-runs `verifying` attempts on their bound candidate and reaps orphan
  verify directories (`orchestrator.ts` `recover`, `verify-dir.ts` `reap`).
- The production entry `main.ts serve` uses `modules` from `apps/core/src/modules.ts`, which is
  currently an empty list (C16 owns it).

## Goals / Non-Goals

Goals: give the e2e flavour deterministic places to crash or to hide a confirmation, with zero
behaviour change when nothing is injected; give the lead the reviewed supervised entry for the live run.
Non-goals: new recovery semantics; process cleanup after a crash; the live run itself.

## Decisions

### D1. Structured hooks, not named failpoints, in C12 code

Lead decision (2026-12-14): no shared `Failpoints` port in `kernel/ports.ts`; each module exposes typed
hooks in the style of `CrashPoint` (the sibling C7 draft passes `ForwardHooks { beforeForward,
afterForward }`). A verify-owned hook object `VerifyHooks` with three members:
`checkStarted(): void`, `finalStep: CrashPoint`, `archiveProbeInconclusive(): boolean`. A frozen
`noHooks` value implements them as no-ops (`false` for the condition). The e2e flavour maps C16's names
onto them: `checkStarted → verify.mid_run`, `finalStep("archive","after") → final.after_archive`,
`finalStep("push","after") → final.after_push`, `archiveProbeInconclusive → archive.inconclusive`.

- Alternative: call `failpoints.hit("verify.mid_run")` with C16's names in C12 code. Rejected: the
  strings would be in the production binary, which C16 INV-SLICE1-004 forbids ("no ... failpoint names
  in the binary"), and C12 would depend on a table that lives in `e2e/`.
- Alternative: a generic `Failpoints` port in C1. Rejected for this change: C1 is not in the gap list,
  and a string-keyed port has the binary problem above.
- Trade-off: each new crash point needs a new member, which is the point (narrow interface, P8).

### D2. `onStart` in the sandbox contract, fired by the sandbox, consumed by the runner

`SandboxInput` gains `onStart?: () => void`, symmetric with `onExit`. `seatbelt()` calls it once,
synchronously, after `Bun.spawn` returned a child with a PID and before awaiting `child.exited`.
`runChecks` forwards only check starts to `hooks.checkStarted()`. The sandbox PID stays at the sandbox boundary.

- Alternative: fire in `runChecks` before calling `sandbox(...)`. Rejected: the child may not exist yet,
  so a crash would not prove "after the real check child started" (gap row).
- Alternative: fire after the child exits. Rejected: the check would be complete.
- Fake sandboxes in tests call `onStart` themselves; a real-Seatbelt test (guarded by
  `TT_REAL_SANDBOX=1`, as `runner.test.ts` already does) proves the child is alive and unfinished when
  the hook runs.
- C16's detector (`prerequisites.ts`) looks for `onStart` in `sandbox.ts`, which this satisfies.

### D3. The finalize driver forwards `finalStep`

`FinalOptions` gains `hooks?: VerifyHooks`. `lifecycle.ts` `drive` passes
`(options(t).hooks ?? noHooks).finalStep` as the fourth argument of `finalizeSequence`. No change to
`finalize.ts`: its `"after"` call already sits after the external operation and before the receipt
commit, which is exactly the gap row's window.

- After an abort at `("archive","after")` the archive row stays `in_flight`; C1 recovery marks it
  `probe`, the registered probe confirms the archive commit, and the next drive resumes at `target`.
  After an abort at `("push","after")` the push probe confirms the remote ref and the drive creates one
  pull request. Both paths exist today and are covered in-process by `finalize-crash.test.ts`; this
  change makes them reachable from the real driver.
- Alternative: a separate lifecycle parameter. Rejected: `FinalOptions` is already the single
  per-task injection point and reaches `finalPort` in both places (D4).

### D4. Inconclusive archive probe inside `finalPort.probe`

At the top of the `archive` branch of `probe`, `if (hooks.archiveProbeInconclusive()) return undefined`.
It covers both callers (the C1 recovery probe registered by `registerSteps` and the in-flight path of
`execute`). `run` is untouched: the row says the recovery probe.

- Result path (existing code): `undefined` → `not_confirmed` → row `unknown` → `finishStep` →
  `outcome_unknown(archive_unconfirmed)` with `unconfirmedStep: "archive"`; no cleanup step runs,
  because cleanup runs only from `awaiting_merge` with `cleanupReady`; the worktree and branch stay.
- Alternative: make `probeArchive` throw. Rejected: it is shared with `archive()`, which would then
  report a failed archive on the run path too.
- Known mismatch: C16's detector checks `final-port.ts` for the text `await probeArchive(lane, tip)`.
  The call stays (after the guard), so C16 must change that detector to look for the hook instead.
  That edit is in C16's path.

### D5. Production stays a no-op by construction and by test

Defaults are applied where the options are read (`?? noHooks`), so every existing caller, including
`journey.ts` and the future production composition, gets no-ops without edits. A test scans
`apps/core/src/**/*.ts` (excluding `*.test.ts` and test fixtures) for C16's four failpoint names and
fails on a hit; an identity test asserts that every read site resolves a missing hook object to the
same `noHooks` object by reference; the unchanged existing suites pass with no hooks injected.

### D6. Crash simulation in C12 tests

The e2e core aborts. In-process tests cannot, so the test hook closes the SQLite store and throws.
Nothing after the hook can commit (the lifecycle's `finalize.interrupted` commit fails on the closed
store and lands in `failures`), which matches an abort. The test then reopens the store from the same
path, runs C1 recovery and `lifecycle.recover()`/`verificationService.recover()`, as
`finalize-crash.test.ts` already does with `Store.open`.

### D7. Real-lane supervisor: a thin, fail-closed CLI plus pure checkers

`apps/core/src/verify/cli/real-lane.ts` keeps the command line of C12 `RUN-PLAN.md` exactly:
`--check|--run --id <run-id> --manifest-sha256 <hex>`. Structure:

1. **Gates** (pure, tested): refuse on CI variables, `--check` with `TT_REAL_AGENTS` set, `--run`
   without `TT_REAL_AGENTS=1`, unknown or extra arguments, a malformed or reused run ID, a dirty
   checkout, a supervisor path that is a symlink or untracked, a run root that exists or is not
   canonical, a socket path of 104 bytes or more, a manifest digest that differs from the recomputed
   import closure (reusing `importInventory` from `apps/core/src/adapters/codex/run-plan.ts`), a Codex
   binary that differs from `generator-manifest.json`, and absent core wiring.
2. **Wiring check**: after the import and binary pins pass, load the production `buildModules`
   from `apps/core/src/modules.ts`. Use deterministic ports and a disposable private SQLite store.
   Inspect only `declare` and `register` with an empty child environment. Never call `start`, recovery,
   the owner surface or a worker. Executor readiness belongs to daemon startup, since checking it
   offline would require running module code that may start processes. Require the effect types
   `dispatch.openLane` (`dispatch/termination.ts`), `dispatch.stop` (`dispatch/cancel.ts`),
   `verification.requested` (`dispatch/verification-port.ts`) and `verification.final`
   (`verify/finalize.ts`). Otherwise it refuses, naming `C16 slice1-closed-loop-e2e task 1.1 and the
   C6 serve follow-up`. Today the builder returns no modules, so it refuses. This lets the file merge now while
   RUN-PLAN's "stop before live execution until wiring is present" holds mechanically.
3. **Live orchestration** (`--run` only): spawns the production core (`main.ts serve`) as a child with a
   private control directory and HOME under `target/u1/<run-id>/`, drives attempts A and B over the
   owner socket, signals only the verified core child PID (checked by PID plus `processStart`, as
   `lanes/records.ts` does for hosts), restarts it once against the same database and socket, and
   forwards Ctrl-C or SIGTERM once to its own children, waiting for cleanup.
   The supervisor uses `verify/cli/owner.ts` to wrap `buildModules` with `buildE2E`. The wrapper
   returns the unchanged graph alongside owner steps backed by a separate observer factory.
   C16 supplies `createObservers(ports)` in `e2e/slice1/real/observers.ts`. Its entry and import
   closure participate in the manifest whenever present. Only a pinned `--run` loads it, and
   missing or invalid observers block startup. The daemon still runs `main.ts serve` with the
   production builder. Adding observer properties to production modules would put fixture and
   journal inspection in the shipping graph and violate INV-SLICE1-004.
4. **Checkers** (pure, tested on hand-written records): binding (all four fields equal across the
   C11 pinned candidate, task, request, result, `evidence.bundle` record and file; candidate and target
   refs; bundle SHA-256), cancellation (every outbound journal offset after the pre-cancel barrier is the
   interrupt or `dispatch.stop`; any start, turn, answer, tool response or retry fails; a gap or missing
   receipt fails), restart (new core PID and boot ID, unchanged host and agent PID plus start identity,
   same pending item, replayed offsets consecutive through the head with no duplicate apply).
5. **Report**: a redacted JSON file written once (`wx`, mode 0600) under the run root with only IDs,
   digests, counts and three verdicts; the lead copies the summary into C16's evidence.

- Alternative: let C16's `e2e/slice1/real/` drive the live run. Rejected: C12 `RUN-PLAN.md` names this
  path and the lead's commands hash it; C16 consumes the verdicts.
- Alternative: compose the core inside the supervisor process. Rejected: RUN-PLAN requires a
  separately restartable core; the restart proof is meaningless in one process.
- Knip: the file is reachable through its test file's imports of the gate and checker functions, as
  `print-checklist.ts` is today; no `knip.jsonc` edit.
- N1: `verify/cli/supervisor.ts` gives each core its own private HOME and rechecks the directory
  on restart. The daemon writes logs relative to HOME (`daemon/serve.ts`), so inheriting the
  owner's HOME could write outside the run root. The supervisor never passes the owner's HOME
  or reads Codex state. C7 builds the agent environment separately (`lanes/host/env.ts`).
  If retained login needs an owner home, stop until the owner authorizes a reviewed C7 profile
  for that access under C12 RUN-PLAN. The foreign-data lint applies without exemptions.

## Risks / Trade-offs

- [Orphaned check child] `seatbelt()` spawns with `detached: true`, so after a core abort at
  `checkStarted` the check keeps running until it ends; recovery reaps its directory and starts a new
  checkout. The re-verification cannot share files with it (fresh `mkdtemp`), but the orphan may run
  concurrently. → Out of scope; recorded for C12 owner review. C16's journey should assert the new
  evidence, not process counts, for this point.
- [Hooks in production code paths] → no-op defaults, no names in source (D5), and C16's binary check.
- [Detector drift] C16 detects gaps by source text → D4 notes the one detector C16 must update.
- [Live model variance] → a phase that does not reach its barrier fails the run; retries are manual
  and recorded by the lead (RUN-PLAN).
- [Supervisor depends on unmerged wiring] → fails closed with the owning change named (D7.2).

## Migration Plan

Additive. No data or schema change. Rollback is reverting the commit; no persisted state refers to the
hooks.
