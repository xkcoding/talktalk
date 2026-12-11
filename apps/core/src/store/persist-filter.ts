// Persist filters (design.md D11): before a transaction writes anything, every string it would
// write — state rows, audit rows, outbox rows, receipts, timers, leases — is passed to every
// registered filter. A match refuses the whole write with `secret_in_payload`, naming the field
// path, never the value. The filters themselves (patterns + exact values) are C3's.
import type { PersistFilter } from "./registry.ts";

/** Path of the first string under `value` that a filter flags, e.g. `effects[0].payload.token`. */
export function findSecret(filters: readonly PersistFilter[], value: unknown, path: string): string | undefined {
  if (filters.length === 0) return undefined;
  if (typeof value === "string") return filters.some((matches) => matches(value)) ? path : undefined;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const hit = findSecret(filters, item, `${path}[${index}]`);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      const keyHit = filters.some((matches) => matches(key)) ? `${path}.<key>` : undefined;
      const hit = keyHit ?? findSecret(filters, item, path === "" ? key : `${path}.${key}`);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

export const WITHHELD = "[withheld]";

/**
 * Replace every string under `value` that a filter flags with `[withheld]`, collecting the paths.
 * For store-written audit rows (refusals, the send gate, recovery), which must record that something
 * happened without ever persisting the matched value.
 */
export function withhold(filters: readonly PersistFilter[], value: unknown, path: string, withheld: string[]): unknown {
  if (filters.length === 0) return value;
  if (typeof value === "string") {
    if (!filters.some((matches) => matches(value))) return value;
    withheld.push(path);
    return WITHHELD;
  }
  if (Array.isArray(value)) return value.map((item, index) => withhold(filters, item, `${path}[${index}]`, withheld));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        // A flagged key is withheld in the value and in every path recorded below it.
        const safeKey = filters.some((matches) => matches(key)) ? (withheld.push(`${path}.<key>`), WITHHELD) : key;
        return [safeKey, withhold(filters, item, path === "" ? safeKey : `${path}.${safeKey}`, withheld)];
      }),
    );
  }
  return value;
}
