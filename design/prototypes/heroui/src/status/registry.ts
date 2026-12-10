/* Registry helpers for screens: words for aria-labels and the aggregation rule. No copy lives here. */
import { KINDS, type StatusKey } from "../../../../system/status.ts";
import { reasonTextOf, specOf } from "./StatusIndicator";

/** The state's word ("" when the state shows no indicator). For aria-labels composed by a screen. */
export const labelOf = (key: StatusKey): string => specOf(key).label ?? "";

/** Reason copy for a reason code from the registry, "" if unknown. For aria-labels. */
export const reasonOf = (code: string): string => reasonTextOf(code) ?? "";

/** Aggregation (states.md §6.1): a parent shows its highest-priority child kind. */
export function aggregate<K extends StatusKey = StatusKey>(keys: readonly K[]): K | null {
  let best: K | null = null;
  for (const k of keys) if (!best || KINDS[specOf(k).kind].priority < KINDS[specOf(best).kind].priority) best = k;
  return best;
}
