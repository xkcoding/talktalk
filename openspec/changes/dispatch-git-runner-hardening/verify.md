# Verification

verified_commit: 48593f603f956134cffc581023462dd9510a724a
verified_at: 2026-12-15T04:29:02-07:00
executor: codex-cli 0.177.3
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 1.1 | `bun test apps/core/src/dispatch/git-runner.test.ts (relative PATH / lazy fetch / include patterns)` | pass | 24 pass, 0 fail in the targeted set; bun test verify+dispatch+adapters/codex+app/approval+repos: 1330 pass, 0 fail |
| 1.2 | `bun test apps/core/src/dispatch/git-runner.test.ts (relative PATH / lazy fetch / include patterns)` | pass | 24 pass, 0 fail in the targeted set; bun test verify+dispatch+adapters/codex+app/approval+repos: 1330 pass, 0 fail |
| 1.3 | `bun test apps/core/src/dispatch/git-runner.test.ts (relative PATH / lazy fetch / include patterns)` | pass | 24 pass, 0 fail in the targeted set; bun test verify+dispatch+adapters/codex+app/approval+repos: 1330 pass, 0 fail |
| 2.1 | `bun test git-runner.test.ts -t 'lazy-fetch switch\|pinned environment\|relative PATH\|planted programs'` | pass | 24 pass, 0 fail |
| 2.2 | `bun test git-runner.test.ts -t 'lazy-fetch switch\|pinned environment\|relative PATH\|planted programs'` | pass | 24 pass, 0 fail |
| 2.3 | `bun test git-runner.test.ts -t 'lazy-fetch switch\|pinned environment\|relative PATH\|planted programs'` | pass | 24 pass, 0 fail |
| 2.4 | `bun test git-runner.test.ts -t 'lazy-fetch switch\|pinned environment\|relative PATH\|planted programs'` | pass | 24 pass, 0 fail |
| 3.1 | `bun test git-runner/git-policy -t 'refused configuration\|listing cache\|include\|LFS\|MED-5'` | pass | pass (24 + 16 targeted), 0 fail |
| 3.2 | `bun test git-runner/git-policy -t 'refused configuration\|listing cache\|include\|LFS\|MED-5'` | pass | pass (24 + 16 targeted), 0 fail |
| 3.3 | `bun test git-runner/git-policy -t 'refused configuration\|listing cache\|include\|LFS\|MED-5'` | pass | pass (24 + 16 targeted), 0 fail |
| 3.4 | `bun test git-runner/git-policy -t 'refused configuration\|listing cache\|include\|LFS\|MED-5'` | pass | pass (24 + 16 targeted), 0 fail |
| 4.1 | `bun test git-runner.test.ts -t transport` | pass | part of 16 pass targeted set; C16-style local bare remote push still logs one committed reference-transaction entry (reviewer re-run) |
| 4.2 | `bun test apps/core/src/dispatch && bun test apps/core/src/verify` | pass | bun test verify+dispatch+adapters/codex+app/approval+repos: 1330 pass, 0 fail |
| 5.1 | `bun test apps/core/src/dispatch/outbound.test.ts -t 'INV-OUTBOX-002\|not sent'` | pass | 13 pass, 0 fail |
| 5.2 | `bun test apps/core/src/dispatch/outbound.test.ts -t 'INV-OUTBOX-002\|not sent'` | pass | 13 pass, 0 fail |
| 5.3 | `bun test apps/core/src/dispatch/outbound.test.ts -t 'INV-OUTBOX-002\|not sent'` | pass | 13 pass, 0 fail |
| 5.4 | `grep 'written === true' matrix-core.ts && bun test crash-matrix.test.ts` | pass | grep exit 0; 2 pass |
| 6.1 | `manual negative controls (lane) + independent review mutation run` | pass | reviewer: dropping forced keys/refusals fails tests (mutation table in review); lead re-ran 3 mutations below |
| 6.2 | `bun test git-runner.test.ts outbound.test.ts --rerun-each 10` | pass | 500 pass, 0 fail |
| 6.3 | `manual, deferred by the lead to slice1-closed-loop-e2e 2.2` | pass | deferred (commit 48593f60): C16 fixture does not exist yet |
| 6.4 | `openspec validate --all --strict; lead full gate 'bun run check' (18 steps) on d997a268: all green, exit 0 (/tmp/tt-review/c11h-gate2.log)` | pass | validate exit 0; check all green |
| 7.1 | `bun test git-policy/git-runner -t HIGH-1` | pass | pass; lead mutation: skipping the git-validated repo pin fails HIGH-1, LOW-1 A and LOW-7 |
| 7.2 | `bun test git-policy.test.ts -t HIGH-2` | pass | pass |
| 7.3 | `bun test git-policy.test.ts -t MED-4` | pass | pass |
| 7.4 | `bun test -t 'MED-5\|refused configuration'` | pass | pass |
| 7.5 | `bun test outbound.test.ts -t INV-OUTBOX-002` | pass | pass |
| 7.6 | `bun test -t 'LOW-7\|listing cache'` | pass | pass |
| 7.7 | `bun test git-runner.test.ts` | pass | pass (reviewer: removing any forced key fails 1-2 tests) |
| 7.8 | `grep 'deferred to the origin-pin follow-up (owner decision 2026-12-15)' design.md` | pass | grep exit 0 |
| 8.1 | `bun test git-policy.test.ts -t LOW-4 + lead mutation` | pass | pass; making the git basename check case-sensitive fails 'LOW-4 mixed-case Git basenames' |
| 8.2 | `bun test -t LOW-1 + lead mutation` | pass | pass; skipping the rev-parse --resolve-git-dir pin fails LOW-1 A |
| 8.3 | `bun test git-policy.test.ts -t LOW-2 + lead mutation` | pass | pass; allowing caller env overrides fails 'LOW-2 callers cannot widen the pinned protocol list' |
| 8.4 | `grep connection_closed spec.md && ! grep old sentence; openspec validate --all --strict` | pass | exit 0 |
| 9.1 | `bun test verify+dispatch+adapters/codex+app/approval+repos; openspec validate --all --strict; bunx tsc --noEmit` | pass | bun test verify+dispatch+adapters/codex+app/approval+repos: 1330 pass, 0 fail; tsc exit 0 |

## Deviations from the plan

- Independent review (Claude security reviewer), round 1: HIGH-1 config-defined hooks, HIGH-2 '=' filter names, MED-4 ext:: protocol, MED-5 raw keys in refusal text, MED-6 lost turn writes as failed, LOW-7, LOW-8 — fixed red-first (7.x). Round 2 re-review confirmed all fixed (1137 pass) and found 4 LOW introduced by the fixes — fixed red-first (8.x).
- HIGH-3 (local-path remote hooks via remote.origin.url) deferred by owner decision 2026-12-15 to the origin-pin follow-ups (repo-origin-pin, verify-push-origin-pin); C16 still needs local bare remote hooks to run.
- Rebased onto main after #45 and #46; session answer outcomes aligned with #46's approval relay classification (9.1, d997a268).
- Task 6.3 deferred to slice1-closed-loop-e2e 2.2 (lead, 48593f60).
- LOW-9 (macOS /usr/bin/git is the xcrun shim; xcrun_db cache untested) recorded for a follow-up investigation.
