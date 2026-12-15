# Verification

verified_commit: 0eb6435e49574f3c3924195f986e24a2b08b823d
verified_at: 2026-12-15T01:10:09-07:00
executor: codex-cli 0.177.3
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 1.1 | `diff review + verify suite` | pass | no mechanical check in the clause; judged from the diff and the verify suite (179 pass) |
| 2.1 | `TT_REAL_SANDBOX=1 bun test apps/core/src/verify/runner.test.ts` | pass | 19 pass 5 fail on this host; the same 5 real-Seatbelt denial-count tests also fail on origin/main here (17 pass 5 fail), so they are host-dependent and pre-existing; the tests this change adds pass |
| 2.2 | `diff review + verify suite` | pass | no mechanical check in the clause; judged from the diff and the verify suite (179 pass) |
| 2.3 | `bun test apps/core/src/verify/orchestrator.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 3.1 | `bun test apps/core/src/verify/lifecycle.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 3.2 | `bun test apps/core/src/verify/lifecycle.test.ts apps/core/src/verify/finalize-crash.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 3.3 | `bun test apps/core/src/verify/lifecycle.test.ts apps/core/src/verify/archive.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 3.4 | `bun test apps/core/src/verify` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 4.1 | `bun test apps/core/src/verify/cli/real-lane.test.ts apps/core/src/verify/cli/checkout.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 4.2 | `bun test apps/core/src/verify/cli/real-lane.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 4.3 | `bun test apps/core/src/verify/cli/real-lane.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 4.4 | `bun test apps/core/src/verify/cli/real-lane.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 4.5 | `bun test apps/core/src/verify/cli/real-lane.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 4.6 | `bun run lint` | pass | exit 0 |
| 5.1 | `bun apps/core/src/verify/cli/lint-tasks.ts openspec/changes` | pass | verify-finalize-failpoints 100% executable |
| 5.2 | `openspec validate --all --strict` | pass | 26 passed 0 failed; bun run check (full, outside sandbox) on the rebased head: all 18 steps PASS |
| 6.1 | `bun test apps/core/src/verify/cli/real-lane.test.ts apps/core/src/verify/cli/preflight.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 6.2 | `bun test apps/core/src/verify/cli/checkout.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 6.3 | `bun test apps/core/src/verify/cli/owner.test.ts apps/core/src/verify/cli/real-lane.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 6.4 | `bun test apps/core/src/verify/cli/real-lane.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 6.5 | `bun test apps/core/src/verify/runner.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 6.6 | `bun test apps/core/src/verify/lifecycle.test.ts` | pass | pass (bun test apps/core/src/verify: 179 pass 0 fail) |
| 4.7 | `manual: lead ran real-lane.ts --check on a clean --no-local clone (packed objects) at ecd156e2 outside CI` | pass | wrong digest -> 'import manifest mismatch'; computed digest 6993d9e0…a19e -> 'missing wiring: C16 slice1-closed-loop-e2e task 1.1 and the C6 serve follow-up'; checkout stayed clean; command line matches RUN-PLAN.md; supervisor SHA-256 c23f2eab32d16d70fbd4d98a3be70a8f4fabfa580a4537c3514f047082baf438 recorded for C16 6.1 |

## Deviations from the plan

- Independent adversarial review (Claude security-engineer): no HIGH. MED-1 (--check ran module start()/recovery before checking pins) fixed: pins first, wiring check without start; MED-2 (packed objects made --check refuse) fixed; MED-3 lead decision: e2e observers come from an e2e-only wrapper builder, never from production modules. LOWs fixed (private HOME aligned with design, checkStarted gets no PID, archive guard placement pinned). Accepted: the substring source scan misses concatenated names (C16 binary check enforces); Seatbelt onStart covered only with TT_REAL_SANDBOX=1.
- First full gate run had one load-sensitive timeout in lanes/tt-server bounds.test.ts (not touched by this change; 8/8 pass alone); the rerun was all green.
- Host note: 5 real-Seatbelt denial-count tests in verify/runner.test.ts fail on this macOS host both here and on origin/main; not covered by CI's real-Seatbelt step; candidate for a separate investigation.
- 0 merge commits; 0 behind origin/main.
