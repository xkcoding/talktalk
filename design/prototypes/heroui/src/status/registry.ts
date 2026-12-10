/* Registry helpers for screens: words for aria-labels and the aggregation rule. No copy lives here. */
import { KINDS, STATUS, type StatusKey } from "../../../../system/status.ts";

/** The state's word ("" when the state shows no indicator). For aria-labels composed by a screen. */
export const labelOf = (key: StatusKey): string => STATUS[key].label ?? "";

/** Aggregation (states.md §6.1): a parent shows its highest-priority child kind. */
export function aggregate(keys: readonly StatusKey[]): StatusKey | null {
  let best: StatusKey | null = null;
  for (const k of keys) if (!best || KINDS[STATUS[k].kind].priority < KINDS[STATUS[best].kind].priority) best = k;
  return best;
}
