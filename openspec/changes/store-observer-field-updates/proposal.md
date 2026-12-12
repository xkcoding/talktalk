# Proposal: store-observer-field-updates (patch to `core-store`)

- **Stage:** 06 (build prototype, in progress since 2026-12-10, `docs/process/stages.md`). A small
  patch to the transition observers that `core-store-extensions` added (merged in PR #15), so that
  C10 `attention-notifications` can be applied without editing `store/`.
- **Serves:** `docs/product/vision.md` §4 P1 (minimal human attention: the owner is told once, when
  the merge is actually ready, instead of polling a PR) and P8 (quality by mechanism: the "notify when
  CI turns green" rule stays a structural hook inside every write path, not a call each origin must
  remember); §5 v1 scope use case U1 (review and merge items, through C10). C10 itself cites P1, P3,
  P5, P9, U1, U2, U5.
- **Architecture:** `docs/architecture/overview.md` §2.11 (notification candidates emitted per
  transition); `openspec/changes/archive/2026-12-11-core-store-extensions/design.md` D4;
  `openspec/changes/attention-notifications/design.md` D1, D5 and its spec scenario "Merge waiting
  notifies once when CI is green or failed" (`specs/attention/spec.md`, requirement "Notification
  candidates follow the registry").

## Why

C10 must create a notification candidate in the same transaction as the change that needs the
owner (INV-NOTIFY-001). One of those changes is not a state change: a task stays in
`awaiting_merge` and only its fields change when the PR observation first reports CI green
(`fields.pr.ci`, predicate `ci_green`, G-15). The merged observer hook fires only for inserts,
deletes and updates that change `state` or `reason` (`apps/core/src/store/writes.ts` `applyUpsert`:
`transitioned = change.op === "insert" || from !== to || fromReason !== reason`), so C10's observer
never sees that update and cannot satisfy its scenario without a second, bypassable path.

Impact if not fixed: "CI turned green, ready to merge" is either silent (violates P1 and C10's
INV-NOTIFY-001) or needs each origin that writes PR fields to call C10 itself, which is exactly the
forgettable call D1 of C10 rejected.

## Current workflow and baseline

There is no running core yet. The baseline is the merged code on `origin/main` 66830dc: observers are
called for state-row inserts, deletes and state/reason changes only, and the test
`observers.test.ts` "observers see inserts, state and reason changes and deletes, never field-only
updates" pins that. No module registers an observer yet (`grep registerTransitionObserver apps`
finds only the store and its tests).

## What Changes

- Observers are also called for a state-row update whose `state` and `reason` are unchanged but at
  least one top-level field's JSON value changed.
- `Transition` gains `fieldsChanged: readonly string[]`: the sorted top-level field keys whose JSON
  value changed (added, removed or different). For an insert, every key of the inserted row's
  fields; for a delete, `[]`; for an update that changes only state or reason, `[]`.
- An update that changes nothing (same state, same reason, identical fields) still commits as
  before (version + 1, audit row) but calls no observer.
- Rounds, the three-round cap, the recovery fallback and the publication rules are unchanged;
  field-only updates made by observers feed the next round like any transition. One attribution
  fix: an `observer_depth` refusal names the observer whose writes made the leftover transitions,
  not every registered observer (review finding 2).
- State-row update patches accept `undefined` to remove a key (`FieldPatch`, review finding 3).

## Capabilities

### Modified Capabilities

- `core-store`: MODIFIED requirements "Transition observers" (its scenario "Field-only update is not
  a transition" keeps its name with the new outcome) and "Observer failure and bounds" (depth
  attribution); ADDED requirement "Changed field keys".

### New Capabilities

None.

## Scope and non-goals

- In scope: `apps/core/src/store/**` (transition computation, `Transition` type, README, tests) and
  this change directory.
- Non-goals: observers for record-kind writes (records are the observers' output, D4 of
  `core-store-extensions`; making them inputs would let observers trigger themselves through their
  own records and is not trivial); the previous field values on `Transition` (observers read the
  current row through `ctx`; see design.md Open questions); C10's predicate and dedupe logic
  (`apps/core/src/attention/**`); `apps/core/src/transport/**`; changing the version or audit
  behaviour of no-op updates.

## Guardrails and human review points

- No new authority: observer writes for field updates pass the same validation, persist filters,
  send gate and audit as any observer write.
- Fail closed is unchanged: more calls can only produce more `observer_failed` refusals, never a
  silent partial commit.
- Behaviour change for observers: one that reacts to "row is in state S" (instead of "row entered
  S") now also fires on field updates of a row in S. The README example and design.md say how to
  guard; no module observer exists yet, so nothing deployed changes.
- Human review: the lead confirms C10 can implement its `ci_green` scenario on this interface
  (task 4.1, `manual:`).

## Success criteria

- Every scenario in the spec delta has a passing test; the field-update test failed on the
  pre-change code (quoted in the commit body).
- `bun test apps/core/src/store --rerun-each 10`, `openspec validate --all --strict` and
  `bun run check` are green.

## Security considerations

- `fieldsChanged` holds field keys only, never values; keys are already persisted in the row and
  pass the persist filters when written. No new data reaches the wire or the audit trail.

## Risks and dependencies

- Depends on `core-store-extensions`, archived on main (PR #16,
  `openspec/changes/archive/2026-12-11-core-store-extensions/`); the delta is checked against the
  merged `openspec/specs/core-store/spec.md`.
- More observer calls per commit: one per field-changing update. C10 benchmarks its observer (C10
  task 2.4); the store's cost per call is one JSON comparison of the changed keys.
- Observer loops: an observer that updates another row's fields on every transition now loops; it
  is still bounded by the three-round cap and fails closed with `observer_depth`.
