# Tasks: u1-verify-finalize (C12)

Tests follow ADR 0003 §2.4: sans-IO units for parsing, policy, classification and tamper checks;
property tests for the pass rules; integration on a real SQLite file with temporary git repositories
and a bare temporary remote; fake `gh` and fake agents; the real `openspec` binary is used in archive
tests (offline). Locks, leases and timeouts use the injected Clock and Scheduler. Paths are under
`apps/core/src/verify/` unless stated.

## 1. Parsing, policy, default checks

- [x] 1.1 `tasks.md` parser with the explicit grammar and per-class counts, line references and the base-versus-candidate comparison. Verify: `bun test apps/core/src/verify/tasks-md.test.ts` (table-driven cases from the spec, plus a corpus test over `scripts/baseline/fixtures` that prints class counts).
- [x] 1.2 Command policy: shell-word parsing, program classification, repo check configuration, `external_not_run` and `unclassified_program`. Verify: `bun test apps/core/src/verify/policy.test.ts` (compound commands, network programs, unknown programs; property test: no command containing an unclassified program is marked runnable).
- [x] 1.3 Default-check detection, confirmation store (table via C1), unconfirmed marking. Verify: `bun test apps/core/src/verify/default-checks.test.ts` over fixture repositories (`package.json`, `Makefile`, `Cargo.toml`, `go.mod`, `openspec/`, none).

## 2. Verification run

- [x] 2.1 Verify directory manager: checkout of `candidateSha`, optional APFS clone mode flagged in evidence, orphan reaping at start. Verify: `bun test apps/core/src/verify/verify-dir.test.ts`.
- [x] 2.2 Sandboxed runner over C7's port: prepare phase, check phase, scrubbed env, timeouts, denial counts. Verify: `bun test apps/core/src/verify/runner.test.ts` including the sandbox probe checks (no network after prepare, no control-directory read, no write outside verify and temp) run with the real `sandbox-exec` guarded by `TT_REAL_SANDBOX=1`, and fake-port cases in the default run.
- [x] 2.3 Result classification and the `verification.result` report to C11 (no fix-round counter in this module). Verify: `bun test apps/core/src/verify/classify.test.ts` (exit codes, 127, timeout, prepare failure, `incomplete` after three infra failures, `unclear` mapping, identical `code_fail` reports with 0 and 2 fix rounds used, and an import check that `apps/core/src/verify/**` reads no fix-round field).
- [x] 2.4 Evidence bundle writer: binding, digest, immutability, addenda, redaction. Verify: `bun test apps/core/src/verify/evidence.test.ts` with INV-VERIFY-002 in titles (rewrite attempts rejected, stale binding unusable, secret tails redacted).
- [x] 2.5 Tamper checks, one module per class, with seeded fixtures. Verify: `bun test apps/core/src/verify/tamper.test.ts` covering all eight flag classes with path and line references and a clean-candidate case (INV-VERIFY-003).
- [x] 2.6 Checklist projection and the pass rules. Verify: `bun test apps/core/src/verify/checklist.test.ts` including a fast-check property that `unmarked`, `manual` and `external_not_run` tasks are never counted as passed (INV-VERIFY-001) and that only base commands appear (INV-VERIFY-004).
- [x] 2.7 Verification orchestrator: trigger dedupe by `candidateSha`, cancel on a newer candidate, restart recovery, free-form tasks, item and notification raising through C10. Verify: `bun test apps/core/src/verify/orchestrator.test.ts` with fault injection at every statement of the pass and fail transitions.

## 3. Accept and finalize

- [x] 3.1 `task.accept` preconditions (candidate SHA, flag acknowledgements, incomplete status) and the audit record of unchecked tasks; `task.sendBack`. Verify: `bun test apps/core/src/verify/accept.test.ts`.
- [x] 3.2 Finalize preflight and the per-repo lock with leases and fencing epoch. Verify: `bun test apps/core/src/verify/lock.test.ts` including a model-based interleaving test of two finalizes on one common dir (including two worktrees of one repo), a different-repo case and a stale-holder case (INV-FINAL-001, INV-FINAL-003).
- [x] 3.3 Git runner that disables hooks and external-command configuration on every invocation and refuses any ref other than the lane branch, force, or remote deletion. Verify: `bun test apps/core/src/verify/git-safe.test.ts` with a repository containing a planted pre-commit hook and `core.fsmonitor` that must not run (INV-FINAL-002).
- [x] 3.4 Work commit, `openspec archive` and the five-condition archive probe, including the partial, failing and unexpected-path cases. Verify: `bun test apps/core/src/verify/archive.test.ts` against temporary repositories using the real `openspec` binary (INV-FINAL-001).
- [x] 3.5 Target-moved path: fetch, merge in a verify directory, conflict, clean merge re-verification, new-flag return. Verify: `bun test apps/core/src/verify/target-moved.test.ts` with a bare temporary remote.
- [x] 3.6 Push and pull-request steps with probes, PR body, diverged remote, crash between steps. Verify: `bun test apps/core/src/verify/push-pr.test.ts` with a fake `gh` and a bare remote (INV-FINAL-004).
- [x] 3.7 Crash-point matrix for the whole finalize sequence. Verify: `bun test apps/core/src/verify/finalize-crash.test.ts` injecting a crash before and after every step; asserts each external effect applied at most once and a consistent final state.

## 4. After the pull request

- [x] 4.1 PR observation (timer and owner refresh), the `pr.observed` key with `ciState`, notify-once-on-green, closed-unmerged handling. Verify: `bun test apps/core/src/verify/observe.test.ts`.
- [x] 4.2 CI failure item, redacted bounded CI log, send-back, and the second accept that reuses the archive and the pull request. Verify: `bun test apps/core/src/verify/ci-failure.test.ts`.
- [x] 4.3 Guarded cleanup (clean worktree at the pushed tip, merge facts, squash case, extra local work, refusal without confirmation). Verify: `bun test apps/core/src/verify/cleanup.test.ts` (INV-FINAL-001).

## 5. Acceptance and gates

- [x] 5.1 Seeded-fixture acceptance run for the spec's correctness and finalize-safety metrics (false passes, tamper classes, unmarked tasks, SHA rechecks, duplicate effects). Verify: `bun test apps/core/src/verify/acceptance.test.ts` passes and prints the counts the spec lists.
- [x] 5.2 R5 conformance report for the repository's own changes (executable-or-manual share per change). Verify: `bun apps/core/src/verify/cli/lint-tasks.ts openspec/changes` exits 0 and prints 100% for every change.
- [x] 5.3 Owner review of the checklist wording and the accept flow with a recorded fake journey. manual: the owner reads the checklist printed by `bun apps/core/src/verify/cli/print-checklist.ts fixtures/golden` and confirms that unchecked tasks are visibly separate from machine-checked ones.
- [x] 5.4 Register INV-VERIFY-001..004 and INV-FINAL-001..004 in test titles. Verify: `bun test packages/protocol/test/invariant-registry.test.ts` (after C0 registers them from this spec).
- [x] 5.5 Final gates. Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0.

Moved from `u1-dispatch-lanes` task 7.3 by owner decision on 2026-12-13. The acceptance criteria are unchanged.
The lead records the live results under C16 before ticking 6.1.

- [x] 5.6 Handed off to slice1-closed-loop-e2e task 6.1 (owner decision 2026-12-14); criteria unchanged; not run here because the core has no production wiring until C16. Verify: manual: compare [C16 task 6.1](../slice1-closed-loop-e2e/tasks.md#6-real-codex-contract-run) with [RUN-PLAN.md](RUN-PLAN.md) and confirm it retains candidate binding, cancellation with no later agent-bound sends, and agent survival across core restart with replay.

## 6. Round 1 review

- [x] 6.1 M1 Flag runner configuration changes at any project depth. Verify: `bun test apps/core/src/verify/tamper.test.ts`.
- [x] 6.2 M2 Distinguish check failures from proven infrastructure failures and isolate cleanup failures. Verify: `bun test apps/core/src/verify/classify.test.ts apps/core/src/verify/orchestrator.test.ts apps/core/src/verify/verify-dir.test.ts apps/core/src/verify/accept.test.ts apps/core/src/verify/acceptance.test.ts`.
- [x] 6.3 M3 Run Git against read-only metadata in Seatbelt and classify sandbox denials as infrastructure failures (narrowed by 8.1 to verifier-owned needs). Verify: `TT_REAL_SANDBOX=1 bun test apps/core/src/verify/runner.test.ts apps/core/src/verify/classify.test.ts`.
- [x] 6.4 M4 Bound Git input and diff processing and publish input failures for owner review. Verify: `bun test apps/core/src/verify/orchestrator.test.ts`.
- [x] 6.5 M5 Restrict ignored-file reuse to safe asynchronous copies and require acknowledgement. Verify: `bun test apps/core/src/verify/verify-dir.test.ts apps/core/src/verify/accept.test.ts`.
- [x] 6.6 L1 Attribute target-move acceptance to the rule under the original owner authorization. Verify: `bun test apps/core/src/verify/lifecycle.test.ts apps/core/src/verify/cleanup.test.ts`.
- [x] 6.7 L2 Require acknowledgement when no check ran. Verify: `bun test apps/core/src/verify/classify.test.ts apps/core/src/verify/accept.test.ts`.
- [x] 6.8 L3 Render accurate checklist flags and escape terminal controls. Verify: `bun test apps/core/src/verify/checklist.test.ts`.
- [x] 6.9 L4 Make finalize exceptions and transient recheck failures visible and retryable without losing acceptance. Verify: `bun test apps/core/src/verify/lifecycle.test.ts apps/core/src/verify/finalize-crash.test.ts`.
- [x] 6.10 L5 Block on an existing closed pull request for the lane branch. Verify: `bun test apps/core/src/verify/lifecycle.test.ts apps/core/src/verify/push-pr.test.ts`.
- [x] 6.11 L6 Document the separate Git and GitHub authentication requirements for publication. Verify: `bun test apps/core/src/verify/git-safe.test.ts` and `awk '/HOME/{h=1} /SSH_AUTH_SOCK/{a=1} /credential[.]helper=/{c=1} /gh auth status/{g=1} END{print "publication prerequisites:",h+a+c+g,"of 4"; exit h+a+c+g!=4}' openspec/changes/u1-verify-finalize/RUN-PLAN.md`.

## 7. Round 1 re-review

- [x] 7.1 N1 Count only trusted sandbox reports and keep candidate output out of classification. Verify: `TT_REAL_SANDBOX=1 bun test apps/core/src/verify/runner.test.ts apps/core/src/verify/classify.test.ts`.
- [x] 7.2 M1 Flag preloads, check scripts, runner inputs and newly added tests for owner review. Document residual gaps. Verify: `bun test apps/core/src/verify/tamper.test.ts apps/core/src/verify/orchestrator.test.ts apps/core/src/verify/acceptance.test.ts`.
- [x] 7.3 N2 Run checks with oversized diffs and report unavailable diff coverage separately. Verify: `bun test apps/core/src/verify/orchestrator.test.ts apps/core/src/verify/accept.test.ts`.
- [x] 7.4 N3 Document the timeout trade-off for a busy host. Verify: `grep -c 'overloaded machine' openspec/changes/u1-verify-finalize/design.md`.
- [x] 7.5 N4 Decide interrupted finalize outcomes in the transaction and retain partially applied work as unknown. Verify: `bun test apps/core/src/verify/lifecycle.test.ts apps/core/src/verify/finalize-crash.test.ts`.

## 8. Round 2 re-review

- [x] 8.1 P1 Classify checks by exit status, restrict infrastructure denials to verifier-owned needs and show notices to dispatch and the owner. Verify: `TT_REAL_SANDBOX=1 bun test apps/core/src/verify/runner.test.ts apps/core/src/verify/classify.test.ts apps/core/src/verify/checklist.test.ts apps/core/src/verify/evidence.test.ts`.
- [x] 8.2 P2 Distinguish an unavailable Seatbelt report from a measured zero in results, notices and evidence. Verify: `bun test apps/core/src/verify/runner.test.ts apps/core/src/verify/classify.test.ts apps/core/src/verify/evidence.test.ts`.
- [x] 8.3 P3 Document profile-application failures and the measured Seatbelt report cost. Verify: `grep -c 'sandbox-exec.*code_fail.*fix round' openspec/changes/u1-verify-finalize/design.md && grep -c 'log show.*1.0–2.8 s' openspec/changes/u1-verify-finalize/design.md`.

## 9. Full gate follow-up

- [x] 9.1 INV-DISPATCH-012 Preserve timeout and overflow outcomes when signaling the Git process group returns EPERM. Verify the direct child fallback with injected failures. Verify: `bun test apps/core/src/dispatch/git-safety.test.ts`.
