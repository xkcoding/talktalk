// What a state-row change reports to the transition observers (change store-observer-field-updates,
// design.md D1): which top-level fields changed, and a frozen `Transition` every observer of a round
// can share without one being able to change what the next one sees.
import type { Transition } from "./registry.ts";
import { canonicalJson } from "./sql.ts";
import type { FieldPatch, JsonValue } from "./types.ts";

/** An own property only: a field named `__proto__` or `toString` must not read Object.prototype. */
const ownValue = (fields: FieldPatch, key: string) => (Object.hasOwn(fields, key) ? fields[key] : undefined);

/** A value as the writer persists it (`JSON.stringify`, e.g. an array hole becomes `null`). */
const asStored = (value: JsonValue): unknown => JSON.parse(JSON.stringify(value));

/**
 * The sorted top-level keys whose JSON value differs between `before` and `after`: added, removed or
 * different (`undefined` in `after`, a merge patch's removal, counts as absent). `before` is the
 * stored row; `after` may hold a patch's raw values, so a touched value is first normalized as it will
 * be stored, then both compare by `canonicalJson` (object members in another order are equal). A value
 * shared by reference (an unchanged key of a merged object) is skipped without either step.
 */
export function changedFields(before: FieldPatch, after: FieldPatch): readonly string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((key) => {
      const was = ownValue(before, key);
      const now = ownValue(after, key);
      if (was === now) return false;
      if (was === undefined || now === undefined) return true;
      return canonicalJson(asStored(was)) !== canonicalJson(asStored(now));
    })
    .toSorted();
}

/** Freeze a transition and its key list (observers share one object per transition). */
export function frozenTransition(transition: Transition): Transition {
  Object.freeze(transition.fieldsChanged);
  return Object.freeze(transition);
}
