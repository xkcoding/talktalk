# Tasks: verify-finalize-failpoints

Owned paths: `apps/core/src/verify/**` only. Tests follow ADR 0003 §2.4 (injected Clock and
Scheduler, no sleeps or polling). Red first: every new or changed test below MUST be run and seen to
fail before its implementation lands; paste the failing line in the PR (AGENTS R11). In-process crash
tests close the SQLite store and throw from the hook, then reopen the same path (design D6).

## 1. Hook object

- [x] 1.1 Add `VerifyHooks` (check started, finalize step boundary as the existing `CrashPoint`, archive probe inconclusive) and the frozen no-op `noHooks` in `apps/core/src/verify/hooks.ts`; the test asserts the no-op members never throw and return false, an identity test asserts that verification settings and `FinalOptions` without hooks resolve to the same `noHooks` object (by reference) at every read site, and a source scan checks every non-test `apps/core/src/**/*.ts` file for the four C16 failpoint names expecting zero matches (C16 INV-SLICE1-004). Verify: `bun test apps/core/src/verify/hooks.test.ts`

## 2. Check-started hook

- [x] 2.1 Add `onStart` to `SandboxInput`; `seatbelt()` calls it once after the child is spawned and before awaiting its exit. The real-Seatbelt test runs a check that writes a marker file only after a short delay, and asserts that at `onStart` the child PID is alive and the marker is absent, then present after exit. Verify: `TT_REAL_SANDBOX=1 bun test apps/core/src/verify/runner.test.ts`
- [x] 2.2 `runChecks` calls `hooks.checkStarted()` from `onStart` for check-phase commands only; `Execution` and `VerificationSettings` carry optional hooks defaulting to `noHooks`. Fake-sandbox test: a prepare plus two checks fire the hook exactly twice. Verify: `bun test apps/core/src/verify/runner.test.ts`
- [x] 2.3 Crash while a check runs: the hook closes the store and throws; after reopening, `verificationService.recover()` re-runs on the same `candidateSha`, no `verification.result` existed before the stop, exactly one exists after, bound to the same four fields. Verify: `bun test apps/core/src/verify/orchestrator.test.ts`

## 3. Finalize hooks

- [x] 3.1 Add optional `hooks` to `FinalOptions`; `lifecycle.ts` `drive` passes `finalStep` (default no-op) to `finalizeSequence`. A recording hook in the `journey()` fixture sees `before` and `after` for work, archive, target, push and pr in order. Verify: `bun test apps/core/src/verify/lifecycle.test.ts`
- [x] 3.2 Stop at `("archive","after")` and at `("push","after")` through the driver, reopen, run C1 recovery and `lifecycle.recover()`: one archive commit, one push to the bare remote, one `pr create` call on the fake `gh`, task `awaiting_merge`. Verify: `bun test apps/core/src/verify/lifecycle.test.ts apps/core/src/verify/finalize-crash.test.ts`
- [x] 3.3 In `finalPort` `probe`, return not confirmed at the archive step while `archiveProbeInconclusive()` is true. Test: stop after the archive commit, restart with the hook true; task `outcome_unknown(archive_unconfirmed)`, open `unknown_outcome` item, worktree and local branch exist, no push, zero `pr create` calls; with the hook false the same commit is confirmed. Verify: `bun test apps/core/src/verify/lifecycle.test.ts apps/core/src/verify/archive.test.ts`
- [x] 3.4 Regression with no hooks injected: the whole C12 verify suite passes unchanged. Verify: `bun test apps/core/src/verify`

## 4. Supervised real-lane entry

- [x] 4.1 Argument and environment gates in `apps/core/src/verify/cli/real-lane.ts` (`--check|--run`, `--id`, `--manifest-sha256`; refuse CI variables, `--run` without `TT_REAL_AGENTS=1`, `--check` with it, unknown or extra arguments, malformed or reused run IDs, a dirty checkout, a symlinked or untracked supervisor), each refusal before any spawn. Verify: `bun test apps/core/src/verify/cli/real-lane.test.ts apps/core/src/verify/cli/checkout.test.ts`
- [x] 4.2 Wiring check: declare and register the production module list on a throwaway store in a private temp directory and require the effect types `dispatch.openLane`, `dispatch.stop`, `verification.requested` and `verification.final`; with today's empty `modules` it refuses naming C16 task 1.1 and the C6 serve follow-up, and with a test module list that registers them it passes. Verify: `bun test apps/core/src/verify/cli/real-lane.test.ts`
- [x] 4.3 Pin and state gates: import closure digest through `importInventory`, Codex binary against `generator-manifest.json`, run root under `target/u1/<run-id>/` that must not exist and must be canonical, socket paths under 104 bytes; each failure names its gate and leaves no new state. Verify: `bun test apps/core/src/verify/cli/real-lane.test.ts`
- [x] 4.4 Pure checkers for binding, cancellation and restart over hand-written records, one passing and one failing record per scenario of the spec (including a missing journal offset, a duplicate apply, a respawned host and a single differing binding field). Verify: `bun test apps/core/src/verify/cli/real-lane.test.ts`
- [x] 4.5 Live orchestration skeleton under `--run`: spawn the production core child with a private control directory and HOME, kill only the spawned child after matching its start identity, restart once, forward Ctrl-C or SIGTERM once and wait for cleanup, write the redacted report once with mode 0600. Tested with a stub child script and no agent. Verify: `bun test apps/core/src/verify/cli/real-lane.test.ts`
- [x] 4.6 The entry passes the foreign-data lint without an allowlist entry and knip finds it reachable. Verify: `bun run lint` and `bun run knip`
- [ ] 4.7 Lead review of the entry before C16 task 6.1. manual: on a clean checkout the lead runs `bun apps/core/src/verify/cli/real-lane.ts --check --id <fresh-id> --manifest-sha256 <digest>` outside CI, confirms the refusal names C16 task 1.1 and the C6 serve follow-up while wiring is absent, compares the command line with C12 `RUN-PLAN.md`, and records the supervisor SHA-256 for C16 task 6.1.

## 5. Gates

- [x] 5.1 R5 conformance of this change. Verify: `bun apps/core/src/verify/cli/lint-tasks.ts openspec/changes`
- [x] 5.2 Final gates. Verify: `openspec validate --all --strict` and `bun run check:fast`

## Workflow follow-up

- C16 maps its failpoint names onto these hooks in its e2e core entry and updates the
  `archive.inconclusive` detector in `e2e/slice1/journeys/prerequisites.ts` (design D4).
- C16 drops or defers its "Unclear external check" scenario (owner decision 2026-12-14, external checks
  are not in Slice 1).
- Archive this change after `u1-verify-finalize`.

## 6. Independent review

- [x] 6.1 MED-1 Check pins before inspecting any module. Limit offline wiring to declaration and registration without startup or recovery. Verify: `bun test apps/core/src/verify/cli/real-lane.test.ts apps/core/src/verify/cli/preflight.test.ts`
- [x] 6.2 MED-2 Verify clean packed checkouts and detect changes without spawning Git in preflight. Verify: `bun test apps/core/src/verify/cli/checkout.test.ts`
- [x] 6.3 MED-3 Compose fixture and journal observers only in the e2e wrapper. Verify: `bun test apps/core/src/verify/cli/owner.test.ts apps/core/src/verify/cli/real-lane.test.ts`
- [x] 6.4 LOW-1 Keep both attempts and the restart on private homes. Document why C7 needs separate authorization. Verify: `bun test apps/core/src/verify/cli/real-lane.test.ts`
- [x] 6.5 LOW-2 Invoke checkStarted without the sandbox PID and document onExit at its declaration. Verify: `bun test apps/core/src/verify/runner.test.ts`
- [x] 6.6 LOW-3 Test that an inconclusive archive probe takes priority over a reachable recorded archive. Verify: `bun test apps/core/src/verify/lifecycle.test.ts` then `openspec validate --all --strict`, `bun test apps/core/src/verify` and `bun run check:fast`.
