# Design: store-observer-field-updates

## Context

First-hand sources:

- `apps/core/src/store/writes.ts` `applyUpsert`: an update merges `fields` shallowly
  (`{...current.fields, ...change.fields}`, serialized with `JSON.stringify`, so a key set to
  `undefined` is removed) and reports a transition only when
  `change.op === "insert" || from !== to || fromReason !== reason`. `applyDelete` always reports one
  (`to: null`, `reason: null`).
- `apps/core/src/store/apply.ts` `applyWrites`: round 0 is the decision; the transitions of round k
  are passed to every observer in round k + 1; at most `MAX_OBSERVER_ROUNDS = 3`; refusals are
  `observer_failed` with leave-one-out attribution; deletion safety reads the final state.
- `apps/core/src/store/registry.ts` `Transition`: `{entity, id, from, to, fromReason, reason,
  version, decider}`.
- `apps/core/src/store/sql.ts` `canonicalJson`: key-sorted JSON text (receipt digests).
- `openspec/changes/attention-notifications/design.md` D1 (items and candidates are written by a
  transition observer), D5 (`task.awaiting_merge` notifies with predicate `ci_green` or reason
  `ci_failed`), and its scenario "Merge waiting notifies once when CI is green or failed".

## Goals / Non-Goals

**Goals:** let an observer see a state-row update that changes only fields, and tell which
top-level fields changed, with no other change to the observer contract.

**Non-Goals:** observers on record-kind writes; previous field values on `Transition`; any C10 rule.

## Decisions

### D1. A field change is a transition; `fieldsChanged` names the keys

`Transition` gains `fieldsChanged: readonly string[]`. The store calls observers for a state-row
update when `state` changed, `reason` changed, or `fieldsChanged` is non-empty.

| Change | `fieldsChanged` | Observers called |
|---|---|---|
| insert | every key of the inserted row's fields, sorted | yes (as before) |
| delete | `[]` | yes (as before, `to: null`) |
| update, state or reason changed, fields identical | `[]` | yes (as before) |
| update, state/reason unchanged, some field's JSON value changed | the changed keys, sorted | **yes (new)** |
| update, state or reason changed and fields changed | the changed keys, sorted | yes |
| update that changes nothing | — | no |

- "Changed" compares the row's stored fields before and after the update, key by key over the union
  of keys: a key added, removed (set to `undefined`) or whose value differs is changed. Values are
  compared by `canonicalJson`, so nested objects with the same members in another key order are equal
  (JSON value equality, not text equality). Only top-level keys are listed: `fields.pr.ci` turning
  green appears as `"pr"`; the observer reads the new value from `ctx.get(entity, id)`.
- Removal is typed (review finding 3): the update patch is `FieldPatch`
  (`{[key]: JsonValue | undefined}`), so `fields: {pr: undefined}` removes `pr` without bypassing the
  type; stored rows stay `JsonObject`. Runtime behaviour is unchanged (the merge is serialized with
  `JSON.stringify`, which drops `undefined`). Record-kind update patches keep `JsonObject`.
- Keys are own properties only (review finding 1): a field named `__proto__`, `toString` or
  `constructor` is compared with `Object.hasOwn`, never against `Object.prototype`.
- Values compare as stored (review round 2): the store compares the stored row with the in-memory
  merge (unchanged keys share references and are skipped), so a touched value is normalized with a
  JSON round trip, exactly as the writer's `JSON.stringify` persists it, before `canonicalJson`; a
  sparse array is `[null]` on both sides. `canonicalJson` itself is unchanged (receipt digests).
- Insert lists every key so an observer can treat "a field appeared" the same way whether the row was
  created with it or received it later. Delete lists none: the row is gone, and `to: null` already
  says so; this keeps the existing delete semantics exactly.
- Sorted keys make the transition deterministic regardless of the order a handler built `fields`.
- The transition object and its `fieldsChanged` array are frozen before the first observer sees them:
  every observer of a round receives the same object, so a mutation by one could otherwise change
  what the next one sees and make registration order matter.
- Alternative: a separate `registerFieldObserver`. Rejected: two hooks would need their own rounds,
  attribution and recovery handling, and C10's rule would have to be split across them; one hook
  with one more field keeps every guarantee of `core-store-extensions` D4 as is.
- Alternative: report changed paths (`pr.ci`). Rejected: deep paths grow with the payload, arrays make
  paths ambiguous, and observers already read the row; top-level keys are enough to filter.
- Alternative: fire on every update, including no-op ones. Rejected: identical PR observations would
  call C10's observer on every poll for nothing, and the brief requires no-op updates not to fire.

### D2. Everything else is unchanged

- The update itself is unchanged: a no-op update still bumps `version`, writes its audit row and
  publishes its `row` event. Only the observer call depends on `fieldsChanged`.
- Field-only updates written by observers are transitions of their round and feed the next round;
  the three-round cap, the "a row changes at most once per transaction" rule, leave-one-out
  attribution, deletion safety and the recovery fallback (`observer_failed` → class rule without the
  hook) apply without modification.
- One attribution fix (review finding 2): `observer_depth` used to name every registered observer.
  Field-only chains make the cap easy to reach next to read-only observers, so it now names the
  round-3 observers whose row changes produced the transitions left over (a row changes at most once
  per transaction, so `entity:id` identifies its writer); all round-3 observers only if none matches.
- Record kinds stay outside the observer contract (D4 of `core-store-extensions`).

## Risks / Trade-offs

- **Observers written for "row is in state S".** An observer that tests only `t.to === S` now also
  fires on field updates of a row already in S, and, for example, tries to insert an item that
  exists (`observer_failed`). Guard with `t.from !== t.to || t.fromReason !== t.reason` to react to
  entering a state, or with `t.fieldsChanged.includes(key)` to react to a field. No module registers
  an observer yet; the README example is updated.
- **Loops.** An observer that updates another row's fields on every transition now produces a new
  transition each round; it stops at the cap with `observer_depth` (fail closed, nothing written).
- **Cost.** Only when an observer is registered, and only for the keys an update's patch touched: a
  JSON round trip plus `canonicalJson` of the old and new value (review finding 4).

## Migration Plan

No schema change and no data migration. `core-store-extensions` is archived (PR #16); the delta
modifies "Transition observers" (keeping every scenario name of the merged spec; "Field-only update
is not a transition" now says the update is not a state transition yet observers are called) and
"Observer failure and bounds" (one scenario added), and adds "Changed field keys".

## Open Questions

- C10's "first reports checks green" needs to know that CI was not green before. With
  `fieldsChanged` and the current row the observer knows that `pr` changed and its new value, not
  its old one. C10 can dedupe by its candidate key (`(entity, id, state, since)` plus predicate,
  existence checked with `ctx.record`), which also covers "later identical observations". If C10
  needs the previous value itself, a follow-up could add `fromFields` (the previous values of the
  changed keys only); it is not added here.
  - Resolved 2026-12-11: the lead confirmed C10 dedupes by its candidate key via `ctx.record`; no
    `fromFields` is needed (task 4.1).
