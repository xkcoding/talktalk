# Verification

verified_commit: b5cab68a3264bc475140c22c902f985846acf29e
verified_at: 2026-12-15T02:35:02-07:00
executor: codex-cli 0.177.3
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 1.1 | `bun test packages/protocol` | pass | 513 pass, 0 fail (rows/commands/secrets suites included) |
| 1.2 | `bun test packages/protocol` | pass | 513 pass, 0 fail |
| 1.3 | `bun test packages/protocol` | pass | 513 pass, 0 fail; PROTOCOL_VERSION {1,2} pin in owner-messages test |
| 2.1 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (records/projection) |
| 2.2 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail |
| 3.1 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (add.test.ts) |
| 3.2 | `bun test apps/core/src/repos/add.test.ts -t detect` | pass | 4 pass, 0 fail |
| 4.1 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (confirm-checks.test.ts) |
| 5.1 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (template-save.test.ts) |
| 5.2 | `bun test apps/core/src/repos/template-save.test.ts -t 'single writer' --rerun-each 10` | pass | 10 pass, 0 fail |
| 6.1 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (discover.test.ts) |
| 6.2 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (refresh.test.ts) |
| 7.1 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (module.test.ts) |
| 7.2 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (owner-channel.test.ts) |
| 8.1 | `openspec validate --all --strict; lead full gate 'bun run check' (18 steps) on b5cab68a3264bc475140c22c902f985846acf29e: all green, exit 0 (/tmp/tt-review/core-repo-onboarding-gate3.log)` | pass | validate exit 0; check all green |
| 9.1 | `bun test apps/core/src/repos/discover.test.ts + lead mutations` | pass | 15 pass. Lead mutation: reading the real GIT_DIR fails the include test; removing every layer (private GIT_DIR, GIT_NO_LAZY_FETCH, protocol.allow=never, GIT_ALLOW_PROTOCOL) fails the promisor test too. Single layers are redundant by design (defense in depth). Discovery never reads repository config, so config hooks (hook.*) and filter drivers cannot apply |
| 9.2 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (confirm-checks.test.ts) |
| 9.3 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (add.test.ts) |
| 9.4 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (discover.test.ts) |
| 9.5 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (discover.test.ts) |
| 9.6 | `bun test apps/core/src/repos` | pass | 50 pass, 0 fail (module.test.ts) |
| 9.7 | `bun run deps:check; bun run typecheck; lead full gate 'bun run check' (18 steps) on b5cab68a3264bc475140c22c902f985846acf29e: all green, exit 0 (/tmp/tt-review/core-repo-onboarding-gate3.log)` | pass | deps:check exit 0 (boundaries pass); typecheck exit 0 |
| 9.8 | `bun test apps/core/src/repos/template-save.test.ts -t 'single writer' --rerun-each 10` | pass | 10 pass, 0 fail |

## Deviations from the plan

- Lane commit c3d94b0f records a deviation from ADR 0003 section 2.4: 744 test lines vs 486 other TypeScript lines, to keep the specified negative cases, Git fixtures and owner-channel journey.
- Independent review (Claude security reviewer): MED-1 repo-local config RCE in discovery and MED-2 external checks refused by label only were fixed red-first (9.1, 9.2), plus LOW-4 and LOW-6 (9.3-9.6).
- Owner decision 2026-12-15: pin the confirmed origin at registration and refuse a push when it changes. That is a follow-up change in the owning modules (repos registration + C12 verify push), not part of this change.
