// Deletion safety (change core-store-extensions, design.md D1b; review finding #6). A timer subject,
// a lease name or an effect subject that refers to a row (`<id>` or `<entity>:<id>`, the same for a
// record kind) is a reference, not a fence: deleting the row would leave the timer armed, the lease
// held and the effect executable. So a delete is refused while such dependents are active, unless
// the same write set disarms, releases or supersedes (by serial key) every one of them.
import type { WriteScope } from "./audit.ts";
import { StoreError } from "./errors.ts";
import type { Writes } from "./types.ts";

interface Target {
  readonly entity: string;
  readonly id: string;
}

function targets(writes: Writes): Target[] {
  return [
    ...(writes.changes ?? []).flatMap((change) =>
      change.op === "delete" ? [{ entity: change.entity, id: change.id }] : [],
    ),
    ...(writes.records ?? []).flatMap((op) => (op.op === "delete" ? [{ entity: op.kind, id: op.id }] : [])),
  ];
}

/** Throws `conflict` (nothing written) when a deleted row still has active dependents. */
export function assertDeletable(scope: WriteScope, writes: Writes): void {
  const deleted = targets(writes);
  if (deleted.length === 0) return;
  const disarmed = new Set((writes.timers ?? []).flatMap((op) => (op.op === "disarm" ? [op.id] : [])));
  const released = new Set((writes.leases ?? []).flatMap((op) => (op.op === "release" ? [op.name] : [])));
  const superseded = new Set((writes.supersede ?? []).map((op) => op.serialKey));
  for (const { entity, id } of deleted) {
    const refs = [id, `${entity}:${id}`] as const;
    const timers = scope.sql
      .all("SELECT id FROM timers WHERE armed = 1 AND subject IN (?, ?) ORDER BY id", ...refs)
      .map((rec) => rec.str("id"))
      .filter((timer) => !disarmed.has(timer));
    const leases = scope.sql
      .all(
        "SELECT name FROM leases WHERE holder IS NOT NULL AND until_ms > ? AND name IN (?, ?) ORDER BY name",
        scope.nowMs,
        ...refs,
      )
      .map((rec) => rec.str("name"))
      .filter((lease) => !released.has(lease));
    const effects = scope.sql
      .all(
        "SELECT id, serial_key FROM outbox WHERE status IN ('pending', 'claimed') AND subject IN (?, ?) ORDER BY created_seq",
        ...refs,
      )
      .filter((rec) => {
        const key = rec.strOrNull("serial_key");
        return key === null || !superseded.has(key);
      })
      .map((rec) => rec.str("id"));
    if (timers.length + leases.length + effects.length === 0) continue;
    throw new StoreError(
      "conflict",
      `${entity}:${id} still has active dependents; disarm, release or supersede them in the same write set`,
      { entity, id, timers, leases, effects },
    );
  }
}
