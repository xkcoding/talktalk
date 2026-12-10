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
