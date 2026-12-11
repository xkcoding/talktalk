# Tasks

All tests run under the isolation preload (ADR 0003 §2.4): real SQLite files only in the temp HOME,
injected ports, no wall clock or sleeps, `--randomize`. The field-update tests are written first and
must fail on the pre-change code (R11); the failure is quoted in the commit body. Paths touched:
`apps/core/src/store/**` and this change directory.

## 1. Artifacts

- [x] 1.1 Write proposal, design, the `core-store` spec delta and tasks. Verify: `openspec validate store-observer-field-updates --strict`

## 2. Red-first tests

- [ ] 2.1 Add `observers-fields.test.ts` covering every scenario of the delta (field-only update fires with `fieldsChanged`, no-op update does not fire, mixed change lists both, inserts list their fields and deletes none, observer field updates feed the next round and loops stop at the cap, frozen transition) and update the old "never field-only updates" expectation in `observers.test.ts`; run them against the unchanged store and record the failures. Verify: `bun test apps/core/src/store/observers-fields.test.ts apps/core/src/store/observers.test.ts` (fails before 3.1, passes after)

## 3. Implementation

- [ ] 3.1 Add `fieldsChanged` to `Transition`; compute it in `applyUpsert` (insert: sorted keys of the inserted fields; update: sorted keys whose `canonicalJson` differs between the stored fields before and after) and in `applyDelete` (`[]`); report an update as a transition when state, reason or a field changed; freeze each transition and its key list. Verify: `bun test apps/core/src/store/observers-fields.test.ts apps/core/src/store/observers.test.ts apps/core/src/store/observers-recovery.test.ts`
- [ ] 3.2 Document the new contract (field updates fire, `fieldsChanged`, how to guard "entered a state") in `apps/core/src/store/README.md`. Verify: `grep -n "fieldsChanged" apps/core/src/store/README.md`

## 4. Review and gates

- [ ] 4.1 Confirm C10 can implement its `ci_green` scenario on this interface. Verify: manual: the lead confirms the `attention-notifications` observer can create its candidate from a `fieldsChanged: ["pr"]` transition plus `ctx.get` and its candidate-key dedupe, or asks for the `fromFields` follow-up (design.md Open Questions)
- [ ] 4.2 Run the repository gates. Verify: `bun test apps/core/src/store --rerun-each 10 && openspec validate --all --strict && bun run check && committed --config committed.toml origin/main..HEAD`
