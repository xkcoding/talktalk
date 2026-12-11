# Tasks

All tests run under the isolation preload (ADR 0003 §2.4): real SQLite files only in the temp HOME,
injected ports, no wall clock or sleeps, `--randomize`. The field-update tests are written first and
must fail on the pre-change code (R11); the failure is quoted in the commit body. Paths touched:
`apps/core/src/store/**` and this change directory.

## 1. Artifacts

- [x] 1.1 Write proposal, design, the `core-store` spec delta and tasks. Verify: `openspec validate store-observer-field-updates --strict`

## 2. Red-first tests

- [x] 2.1 Add `observers-fields.test.ts` covering every scenario of the delta (field-only update fires with `fieldsChanged`, no-op update does not fire, mixed change lists both, inserts list their fields and deletes none, observer field updates feed the next round and loops stop at the cap, frozen transition) and update the old "never field-only updates" expectation in `observers.test.ts`; run them against the unchanged store and record the failures. Verify: `bun test apps/core/src/store/observers-fields.test.ts apps/core/src/store/observers.test.ts` (fails before 3.1, passes after)

## 3. Implementation

- [x] 3.1 Add `fieldsChanged` to `Transition`; compute it in `applyUpsert` (insert: sorted keys of the inserted fields; update: sorted keys whose `canonicalJson` differs between the stored fields before and after) and in `applyDelete` (`[]`); report an update as a transition when state, reason or a field changed; freeze each transition and its key list. Verify: `bun test apps/core/src/store/observers-fields.test.ts apps/core/src/store/observers.test.ts apps/core/src/store/observers-recovery.test.ts`
- [x] 3.2 Document the new contract (field updates fire, `fieldsChanged`, how to guard "entered a state") in `apps/core/src/store/README.md`. Verify: `grep -n "fieldsChanged" apps/core/src/store/README.md`

## 4. Review and gates

- [x] 4.1 Confirm C10 can implement its `ci_green` scenario on this interface. Verify: manual: the lead confirms the `attention-notifications` observer can create its candidate from a `fieldsChanged: ["pr"]` transition plus `ctx.get` and its candidate-key dedupe, or asks for the `fromFields` follow-up (design.md Open Questions)
  - Lead confirmed 2026-12-11: C10 builds on `fieldsChanged` and dedupes by its candidate key via `ctx.record`; no `fromFields` needed.
- [x] 4.2 Run the repository gates. Verify: `bun test apps/core/src/store --rerun-each 10 && openspec validate --all --strict && bun run check && committed --config committed.toml origin/main..HEAD`

## 5. Review rework (Codex review findings 1–4)

- [x] 5.1 Read field values from own properties only, so fields named `__proto__`, `toString` or `constructor` are added, changed and removed like any other key (finding 1). Verify: `bun test apps/core/src/store/observers-fields.test.ts -t "own fields"`
- [x] 5.2 Attribute `observer_depth` to the round-3 observers whose row changes produced the leftover transitions, not to every registered observer (finding 2). Verify: `bun test apps/core/src/store/observers-fields.test.ts -t "round cap"`
- [x] 5.3 Type state-row update patches as `FieldPatch` so `fields: {key: undefined}` removes a key without bypassing the type (finding 3). Verify: `bunx tsc -p apps/core/tsconfig.json --noEmit && bun test apps/core/src/store/observers-fields.test.ts -t "typed patch"`
- [x] 5.4 Compare fields only when an observer is registered, against the in-memory merge so unchanged keys are skipped by reference (finding 4). Verify: `bun test apps/core/src/store/observers-fields-cost.test.ts`
- [x] 5.5 Make the no-op test pin receipts, audit rows and published events and end with a firing field change, so it fails on the pre-change store. Verify: `bun test apps/core/src/store/observers-fields.test.ts -t "changes nothing"`
- [x] 5.6 Re-run the repository gates. Verify: `bun test apps/core/src/store --rerun-each 10 && openspec validate --all --strict && bun run check && committed --config committed.toml origin/main..HEAD`
- [x] 5.7 Compare a touched value as it will be stored (JSON round trip before `canonicalJson`), so a sparse array patch fires exactly when the stored JSON changes (review round 2). Verify: `bun test apps/core/src/store/observers-fields.test.ts -t "sparse array"`
- [x] 5.8 Re-run the repository gates after 5.7. Verify: `bun test apps/core/src/store --rerun-each 10 && openspec validate --all --strict && bun run check && committed --config committed.toml origin/main..HEAD`
