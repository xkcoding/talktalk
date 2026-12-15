# Verification

verified_commit: ba1ae7622e1f01f399d761bc85de63c5995ec3ea
verified_at: 2026-12-14T10:34:22-07:00
executor: codex-cli 0.177.3
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 1.1 | `openspec validate lane-host-forward-failpoints --strict` | pass | valid |
| 2.1 | `bun test forward-hooks.test.ts -t recv-log` | pass | 1 pass 0 fail |
| 2.2 | `bun test forward-hooks.test.ts -t INV-OUTBOX-002` | pass | 6 pass 0 fail |
| 2.3 | `bun test forward-hooks.test.ts -t 'INV-LANE-001\|INV-LANE-002'` | pass | 4 pass 0 fail |
| 2.4 | `bun test forward-hooks.test.ts entry.test.ts -t INV-SLICE1-004` | pass | 5 pass 0 fail; main.ts bundle has no forward hook names (independent review) |
| 3.1 | `bun test writes.test.ts (+2.3)` | pass | 5 pass 0 fail |
| 3.2 | `bun test forward-hooks.test.ts -t 'INV-OUTBOX-002\|recv-log'` | pass | covered by 2.1/2.2 runs, pass |
| 3.3 | `bunx tsc -p apps/core/tsconfig.json --noEmit (+2.4)` | pass | exit 0 |
| 3.4 | `bun test forward-hooks.test.ts --rerun-each 10 && bun test apps/core/src/lanes apps/core/src/tt` | pass | 140 pass / 221 pass, 0 fail |
| 4.1 | `manual: lead review of the test entry and design` | pass | confirmed: C16's e2e entry can compose the lane-host subcommand with hooks mapped from lane.before_forward / lane.after_forward and arm them in the lane-host process without editing C7 or C11 paths |
| 4.2 | `openspec validate --all --strict; bun run check on ba1ae7622e1f01f399d761bc85de63c5995ec3ea (rebased on main)` | pass | all 18 steps PASS, check: all green |
| 5.1 | `bun test forward-hooks.test.ts -t 'production source'` | pass | 2 pass 0 fail |
| 5.2 | `bun test forward-hooks.test.ts -t INV-OUTBOX-002` | pass | 6 pass 0 fail |
| 5.3 | `bun test forward-hooks/writes (blocked reader, flush)` | pass | pass; lead mutation: reverting the serialized-write fix fails 2 tests |
| 5.4 | `bun test forward-hooks.test.ts -t 'cannot replace'` | pass | 1 pass 0 fail |
| 5.5 | `grep 'any write that reaches the selected hook' design.md` | pass | present |
| 6.1 | `bun test apps/core/src/lanes/endpoint apps/core/src/lanes/host` | pass | pass; reverting endpoint.ts to its pre-change version fails 7 tests (independent review) |
| 6.2 | `bun test endpoint host tt-server` | pass | 103 pass 0 fail |
| 7.1 | `bun test forward-hooks writes` | pass | pass; lead mutation: reverting the MED-1 fix fails 'blocked reader … exit during the second' and 'rejected flush … unknown' |
| 7.2 | `bun test apps/core/src/lanes/endpoint` | pass | pass; lead mutation: reverting the MED-3 fix fails 'another lane cannot confirm writes or deliveries with identical keys' |
| 7.3 | `bun test forward-hooks.test.ts -t 'padding bytes\|blocked reader'` | pass | 4 pass 0 fail |
| 7.4 | `bun test forward-hooks.test.ts -t 'production source' --rerun-each 10` | pass | 20 pass 0 fail |

## Deviations from the plan

- Owner-approved scope addition (2026-12-14): LaneEndpoint.write returns a distinct outcome_unknown when the write frame was sent and the connection closed before a reply; lead addition: deliver does the same for tt answers. no_lane_host stays for never-sent.
- Lead decision: pre-existing MED (any lane host could confirm another lane's pending write or delivery with identical keys) fixed here, same module and same exactly-once concern.
- Two independent adversarial reviews (Claude security-engineer). Review 1: no MED+ introduced; LOWs fixed in task group 5. Review 2: MED-1 (a flush failure could report a delivered line as lane_closed) and MED-3 fixed in task group 7 with LOW-1/LOW-2.
- Known, outside this change's paths: C13 questions/register.ts maps outcome_unknown to completed and C11 dispatch/outbound.ts maps it to failed; handled by the downstream change approval-unknown-write-outcome (C8/C13) and a possible C11 follow-up. Neither consumer is composed in production yet; approval-unknown-write-outcome must merge before C16 composes them. Test-only dispatch/matrix-core.ts:145 treats the truthy string as success.
- Accepted: write/deliver waits have no timeout (pre-existing); a too-large frame is reported outcome_unknown (safe side).
- Rebased on main after core-daemon-module-assembly; 0 merge commits, 0 behind origin/main.
