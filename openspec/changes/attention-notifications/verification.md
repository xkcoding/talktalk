# Verification evidence

Verified locally on 2026-12-11. C10 exposes integration ports for C15/C16; this is not native notifier
or assembled application acceptance. Store and protocol source files were not modified.

`bun run check:fast` exited 0:

| step | status | time | note |
| --- | --- | --- | --- |
| format | PASS | 0.2s | 41 changed files |
| lint | PASS | 1.5s | 36 files |
| css-motion | SKIP | 0.0s | no changed CSS |
| typecheck | PASS | 1.3s | 3 projects |
| tests | PASS | 38.0s | core and shell |
| tests --rerun-each 10 | PASS | 60.2s | 14 new/changed test files |

- `openspec validate --all --strict`: 18 passed, 0 failed.
- `bun run ratchet`: zero suppressions, oversized files and knip findings.
- `committed --config committed.toml origin/main..HEAD`: passed.
- `bun test apps/core/src/attention`: 57 passed, 0 failed, 4240 assertions.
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

## Remaining acceptance

- **1.3a:** `bun apps/core/src/attention/testing/ci-first-green.ts` still exits 1 with
  `CI first green must create one candidate in its commit`, actual 0, expected 1. The agreed
  `fieldsChanged` callback contract is tested, but actual field-only delivery awaits
  `store-observer-field-updates`. This dependency does not block other C10 work.
Task **2.5**: owner authorized an aggregate-only synthetic corpus on 2026-12-11.
`bun test apps/core/src/attention/u2-replay.test.ts` passes 4 tests and 1299 assertions. Each of
three schedules (current, stale-before-answer, stale-before-send) reports 27/27 same-commit items,
27/27 named contexts, 0 duplicates and 0 stale deliveries. Current origins deliver exactly one
answer each; stale origins deliver none. No historical/private transcripts are used.

Task **3.3**: owner approved 2026-12-11, as-is, for all 19 states in
`apps/core/src/attention/wording-catalogue.md`. The completeness test passes.

Only task 1.3a remains unticked. No push, merge, PR or archive was performed.
