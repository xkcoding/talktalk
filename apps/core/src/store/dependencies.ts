// Deletion safety (change core-store-extensions, design.md D1b; review findings #6 and round 2). A
// timer subject, a lease name or an effect subject that refers to a row (`<id>` or `<entity>:<id>`,
// the same for a record kind) is a reference, not a fence: deleting the row would leave the timer
// armed, the lease held and the effect executable. So a transaction may not end with a deleted row
// that still has such active dependents. The check reads the transaction's final state, after the
// decision's writes and every observer round: cleanup anywhere in the transaction counts (a disarm,
// a release, a supersede, the firing timer itself), and so does a dependent created or re-armed in it.
import type { WriteScope } from "./audit.ts";
import type { Writes } from "./types.ts";

/** A part of the transaction's writes: the decision's own (`observer` undefined) or one observer's. */
export interface Contribution {
  readonly observer: string | undefined;
  readonly writes: Writes;
}

export interface Dangling {
  readonly entity: string;
  readonly id: string;
  readonly timers: readonly string[];
  readonly leases: readonly string[];
  readonly effects: readonly string[];
  /** The observer that deleted the row or created one of its dependents; undefined: the decision. */
  readonly observer: string | undefined;
}

function deletes(writes: Writes): { entity: string; id: string }[] {
  return [
    ...(writes.changes ?? []).flatMap((change) =>
      change.op === "delete" ? [{ entity: change.entity, id: change.id }] : [],
    ),
    ...(writes.records ?? []).flatMap((op) => (op.op === "delete" ? [{ entity: op.kind, id: op.id }] : [])),
  ];
}

/** Whether `writes` deleted the row or created one of the dependents found on it. */
function implicates(writes: Writes, found: Omit<Dangling, "observer">, refs: readonly string[]): boolean {
  return (
    deletes(writes).some((target) => target.entity === found.entity && target.id === found.id) ||
    (writes.timers ?? []).some((op) => op.op === "arm" && found.timers.includes(op.id)) ||
    (writes.leases ?? []).some((op) => op.op === "acquire" && found.leases.includes(op.name)) ||
    (writes.effects ?? []).some((effect) => effect.subject !== undefined && refs.includes(effect.subject))
  );
}

/** The first row deleted in this transaction that still has active dependents in its final state. */
export function danglingDependents(scope: WriteScope, parts: readonly Contribution[]): Dangling | undefined {
  for (const { entity, id } of parts.flatMap((part) => deletes(part.writes))) {
    const refs = [id, `${entity}:${id}`] as const;
    const found = {
      entity,
      id,
      timers: scope.sql
        .all("SELECT id FROM timers WHERE armed = 1 AND subject IN (?, ?) ORDER BY id", ...refs)
        .map((rec) => rec.str("id")),
      leases: scope.sql
        .all(
          "SELECT name FROM leases WHERE holder IS NOT NULL AND until_ms > ? AND name IN (?, ?) ORDER BY name",
          scope.nowMs,
          ...refs,
        )
        .map((rec) => rec.str("name")),
      effects: scope.sql
        .all(
          "SELECT id FROM outbox WHERE status IN ('pending', 'claimed') AND subject IN (?, ?) ORDER BY created_seq",
          ...refs,
        )
        .map((rec) => rec.str("id")),
    };
    if (found.timers.length + found.leases.length + found.effects.length === 0) continue;
    const culprit = parts.find((part) => part.observer !== undefined && implicates(part.writes, found, refs));
    return { ...found, observer: culprit?.observer };
  }
  return undefined;
}
