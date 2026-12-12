# Verification evidence

Verified locally on 2026-12-11. C10 exposes integration ports for C15/C16; this is not native notifier
or assembled application acceptance. Store and protocol source files were not modified.

## Post-rebase command results

| Command | Exit code | Evidence |
| --- | --- | --- |
| `git rebase origin/main` | 0 | Local-only rebase onto PR #18, `990ef98`; no conflicts |
| `bun install --cwd=design --frozen-lockfile` | 0 | Design dependencies installed; lockfile unchanged |
| `openspec validate --all --strict` | 0 | 18 passed, 0 failed |
| `bun run check` (initial sandboxed attempt) | 1 | Local socket permission failures in loopback and Rust IPC tests |
| `bun run check` (local socket access permitted) | 0 | All 18 gates passed, including `design:verify` and Rust |
| `committed --config committed.toml origin/main..HEAD` | 0 | Conventional commit history validated |
| `bun run check:fast` | 0 | All affected checks and ten reruns of changed tests passed |

The first full run had 1609 passing JS tests and one loopback-test failure; eight Rust IPC tests
failed with `PermissionDenied / Operation not permitted`. The same full command passed after
allowing its local test sockets. No tests, code or assertions were changed between those runs.

### Full check summary

| Step | Status | Time |
| --- | --- | --- |
| format | PASS | 3.6s |
| lint | PASS | 6.8s |
| css-motion | PASS | 0.4s |
| typecheck | PASS | 4.5s |
| tests | PASS | 102.8s |
| knip | PASS | 13.9s |
| ratchets | PASS | 4.8s |
| typos | PASS | 1.2s |
| commit messages | PASS | 0.3s |
| gitleaks | PASS | 2.4s |
| boundaries | PASS | 5.7s |
| openspec | PASS | 1.0s |
| shell build | PASS | 5.0s |
| core compile | PASS | 1.2s |
| rust | PASS | 48.7s |
| actionlint | PASS | 0.4s |
| zizmor | PASS | 0.6s |
| design:verify | PASS | 1.6s |

Rust includes fmt, clippy, nextest, deny and shear. Design verification was executed, not skipped.
### Fast check summary

| Step | Status | Time | Note |
| --- | --- | --- | --- |
| format | PASS | 1.4s | 44 changed files |
| lint | PASS | 2.9s | 38 files |
| css-motion | SKIP | 0.0s | no changed CSS |
| typecheck | PASS | 2.0s | 3 projects |
| tests | PASS | 71.6s | core and shell |
| tests --rerun-each 10 | PASS | 100.3s | 15 new/changed test files |

Earlier local WebKit preview: Chinese permission banner and onboarding rendered; buttons were
“打开通知设置” and “开启通知”; zero page errors. Temporary preview files and server were removed.

## Regressions found during integration

The golden journey follows real protocol transitions through `finalizing`. Shared task/approval
creation initially failed with `observer_failed / SQLITE_CONSTRAINT_UNIQUE`; atomic clear-and-reask
initially left zero open items. The observer now nominates one shared-request subject and groups the
old item's closure with its successor creation. Both write orders pass for both regressions.

Follow-up verification found one unused corpus type export and a pre-existing boundary violation
from the standalone CI acceptance script importing testkit. The type is now private, and that
command invokes the isolated Bun test runner. Following PR #18, the opt-in switch and simulated
callback test are removed: normal gates execute the real-store first-green regression. No store
implementation was changed in this branch.

One full repeated-test run hit the existing suppression property's 5-second test deadline
(`100 randomized presence/candidate sequences`, 5111.93ms; gate seed 2496790853). The suppression
property now runs four deterministic batches of 25 sequences (seeds 301–304), retaining 100 total
sequences and all assertions without changing deadlines or adding retries. The focused suppression
suite passes 9 tests. A later package run hit the same limit in the 50-schedule interleaving test
(5275.49ms; gate seed 2082654362); its identical 50 seeds now run in batches of ten. The analogous
100-sequence count property is also split into four batches of 25 (seeds 203–206). The final gate
result above includes these changes; no assertions or total sequence counts were removed.

## Acceptance status

Task **1.3a**: completed after the owner-authorized local rebase onto `origin/main` at PR #18,
`990ef98`. Before rebase, the existing real-store acceptance command exited **1**:
`CI first green must create one candidate in its commit`, actual **0**, expected **1**. After rebase,
it exited **0**, using the previously prepared field handling. The observer now consumes mandatory
`Transition.fieldsChanged` directly; update fixtures accept `FieldPatch` (`undefined` removes a key).

`bun test apps/core/src/attention/field-observer.test.ts` and the standalone command both exit **0**.
The normal suite verifies same-commit candidate visibility and receipt sequence, exactly one post,
a second genuinely changed green PR, a JSON-equivalent no-op, unrelated fields, and PR removal and
re-addition. Dedupe uses `ctx.record` with `(entity,id,state,since)`; no old field value is needed.

Task **2.5**: owner authorized an aggregate-only synthetic corpus on 2026-12-11.
`bun test apps/core/src/attention/u2-replay.test.ts` passes 4 tests and 1320 assertions. Each of
three schedules (current, stale-before-answer, stale-before-send) reports 27/27 same-commit items,
27/27 named contexts, 0 duplicates and 0 stale deliveries. Each approval creates its
`task.waiting_approval` mirror in the same write set, with the audit command ID checked. Current origins deliver exactly one
answer each; stale origins deliver none. The final strengthened replay also passes a separate
`--rerun-each 10` check (40 tests, 13200 assertions), plus lint and types. No historical/private
transcripts are used.

Task **3.3**: owner approved 2026-12-11, as-is, for all 19 states in
`apps/core/src/attention/wording-catalogue.md`. The completeness test passes.

All 17 tasks are verified and ticked, including task 4.3 with full post-rebase gates. No push, merge, PR or archive was performed.
