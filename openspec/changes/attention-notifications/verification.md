# Verification evidence

Verified locally on 2026-12-11. C10 exposes integration ports for C15/C16; this is not native notifier
or assembled application acceptance. Store and protocol source files were not modified.

`bun run check:fast` exited 0:

| step | status | time | note |
| --- | --- | --- | --- |
| format | PASS | 0.3s | 44 changed files |
| lint | PASS | 1.7s | 38 files |
| css-motion | SKIP | 0.0s | no changed CSS |
| typecheck | PASS | 1.2s | 3 projects |
| tests | PASS | 54.9s | core and shell |
| tests --rerun-each 10 | PASS | 98.8s | 15 new/changed test files |

- `openspec validate --all --strict`: 18 passed, 0 failed.
- `bun run ratchet`: zero suppressions, oversized files and knip findings.
- `bun run deps:check`: zero dependency violations (configured SWC parser; existing TypeScript
  compiler-API compatibility warning).
- `committed --config committed.toml origin/main..HEAD`: passed.
- Initial `bun test apps/core/src/attention`: 57 passed, 0 failed, 4240 assertions; the subsequent
  synthetic replay adds the 4 tests and 1320 assertions documented below and included in the gate.
- `bun test apps/shell/src/notifications`: 4 passed, 0 failed, 19 assertions.
- `bun test packages/protocol/test/invariant-registry.test.ts`: passed. All ten C10 invariant IDs
  are present in test titles; the registry's other pending IDs belong to other changes.
- Local WebKit preview: Chinese permission banner and onboarding rendered; buttons were
  “打开通知设置” and “开启通知”; zero page errors. Temporary preview files and server were removed.

## Regressions found during integration

The golden journey follows real protocol transitions through `finalizing`. Shared task/approval
creation initially failed with `observer_failed / SQLITE_CONSTRAINT_UNIQUE`; atomic clear-and-reask
initially left zero open items. The observer now nominates one shared-request subject and groups the
old item's closure with its successor creation. Both write orders pass for both regressions.

Follow-up verification found one unused corpus type export and a pre-existing boundary violation
from the standalone CI acceptance script importing testkit. The type is now private, and that
command invokes the isolated Bun test runner with `TT_ATTENTION_FIELD_ACCEPTANCE=1`. Its actual
store assertion still fails (0 candidates instead of 1); normal gates run the anticipated callback
contract only. No store implementation was changed to make that dependency acceptance pass.

One full repeated-test run hit the existing suppression property's 5-second test deadline
(`100 randomized presence/candidate sequences`, 5111.93ms; gate seed 2496790853). The suppression
property now runs four deterministic batches of 25 sequences (seeds 301–304), retaining 100 total
sequences and all assertions without changing deadlines or adding retries. The focused suppression
suite passes 9 tests. A later package run hit the same limit in the 50-schedule interleaving test
(5275.49ms; gate seed 2082654362); its identical 50 seeds now run in batches of ten. The analogous
100-sequence count property is also split into four batches of 25 (seeds 203–206). The final gate
result above includes these changes; no assertions or total sequence counts were removed.

## Acceptance status

- **1.3a:** `bun apps/core/src/attention/testing/ci-first-green.ts` still exits 1 with
  `CI first green must create one candidate in its commit`, actual 0, expected 1. The agreed
  `fieldsChanged` callback contract is tested, but actual field-only delivery awaits
  `store-observer-field-updates`. This dependency does not block other C10 work.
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

Only task 1.3a remains unticked. No push, merge, PR or archive was performed.
