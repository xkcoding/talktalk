# Verification

verified_commit: a708d4c1abde6f6584660309efef56b50209bab8
verified_at: 2026-12-14T03:24:54-07:00
executor: codex-cli 0.177.3
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 1.1-4.3, 6.1-6.10, 7.1-7.5, 8.1-8.2 | `bun test apps/core/src/verify (all 23 files named by these tasks' Verify lines)` | pass | 153 pass, 0 fail across 23 files on 9f03d3b9; crash points 12, SHA rechecks 106/106, interleaved operations 0, duplicate effects 0. Independent Claude reviewer reverted each round-1..3 fix in a /tmp clone and the named tests failed. |
| 2.2, 6.3, 7.1, 8.1 | `TT_REAL_SANDBOX=1 bun test runner/classify/checklist/evidence` | pass | 44 pass, 0 fail with the real sandbox-exec. Reviewer re-ran the scratch cases: printed or forged denial text gives 0 denials; candidate-caused real denials keep code_fail with a notice; no acknowledgeable incomplete. |
| 5.1 | `bun test apps/core/src/verify/acceptance.test.ts` | pass | 2 pass; printed counts match the spec. |
| 5.2 | `bun apps/core/src/verify/cli/lint-tasks.ts openspec/changes` | pass | exit 0 and 100% for every active change at a708d4c1 (after normalising 11 verification clauses in core-daemon-lifecycle and u2-decision-relay; every command string unchanged, checked by diffing the backtick spans). |
| 5.3 | `manual: owner review of checklist wording and accept flow` | pass | Owner approved 2026-12-14 (recorded in commit 5f6629a9). |
| 5.4 | `bun test packages/protocol/test/invariant-registry.test.ts` | pass | 1 pass. |
| 5.5 | `openspec validate --all --strict; bun run check` | pass | validate 18/18 at a708d4c1; bun run check exit 0 on 9f03d3b9 with all 18 steps PASS (format, lint, css-motion, typecheck, tests, knip, ratchets, typos, commit messages, gitleaks, boundaries, openspec, shell build, core compile, rust, actionlint, zizmor, design:verify). a708d4c1 changes only Markdown; typos clean. |
| 5.6 | `manual: C16 6.1 retains the RUN-PLAN.md criteria` | pass | Handed off to slice1-closed-loop-e2e task 6.1 by owner decision 2026-12-14 (commit 8bb2d791); criteria unchanged. |
| 6.11 | `git-safe test plus the RUN-PLAN.md prerequisite check` | pass | publication prerequisites: 4 of 4. |
| 7.4, 8.3 | `grep in design.md` | pass | 1 match each. |
| 9.x (EPERM fix) | `bun test apps/core/src/dispatch/git-safety.test.ts` | pass | 20 pass; the deterministic EPERM-injection tests cover the timeout and overflow paths. |

## Deviations from the plan

- Three independent Claude security-review rounds (M1-M5, L1-L6, N1-N4, P1-P3) were fixed red-first. Accepted LOW findings: the denial allowlist is effectively unreachable because the profile allows all three needs; a candidate that edits flagged install inputs can still force an incomplete through a failing prepare; a cold `log show` often yields denial_count_unavailable (the verdict is unaffected); a process name containing '(' hides its own denials.
- Residual gap stated in the spec: matching file names cannot cover all candidate code (transitive imports from preloads, or an existing test that exits early).
- L6 publication credentials (HOME, SSH_AUTH_SOCK, credential.helper, gh auth) are documented in RUN-PLAN.md and exercised in C16 6.1.
- The verifier is not yet wired into the daemon; C16 1.1 registers the modules.
- Lead full gate on 95c487d6 was red (2 fails). INV-DISPATCH-012 EPERM on the timeout path was fixed in 9f03d3b9. tt-server bounds.test.ts 'a repeat is judged by the stored call' timed out at 5223 ms against 5000 ms under full-suite load; it passes 3/3 in isolation, is outside this diff, and is recorded as load-sensitive.
- The lint-tasks rule is repository-wide. 11 verification clauses in two merged changes were reworded once to the accepted form (a708d4c1).
