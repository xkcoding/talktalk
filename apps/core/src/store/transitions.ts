// What a state-row change reports to the transition observers (change store-observer-field-updates,
// design.md D1): which top-level fields changed, and a frozen `Transition` every observer of a round
// can share without one being able to change what the next one sees.
import type { Transition } from "./registry.ts";
import { canonicalJson } from "./sql.ts";
import type { JsonObject } from "./types.ts";

/**
 * The sorted top-level keys whose JSON value differs between `before` and `after`: added, removed or
 * different. Values compare by `canonicalJson`, so object members in another order are equal.
 */
export function changedFields(before: JsonObject, after: JsonObject): readonly string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((key) => {
      const was = before[key];
      const now = after[key];
      if (was === undefined || now === undefined) return was !== now;
      return canonicalJson(was) !== canonicalJson(now);
    })
    .toSorted();
}

/** Freeze a transition and its key list (observers share one object per transition). */
export function frozenTransition(transition: Transition): Transition {
  Object.freeze(transition.fieldsChanged);
  return Object.freeze(transition);
}
