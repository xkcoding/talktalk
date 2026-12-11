// The write scope of one transaction and the audit insert every write path shares (design.md D1 of
// core-store-outbox; INV-STORE-008): one gapless audit row per transition, persist-filtered values
// stored as `[withheld]`.
import type { Id, IdPrefix, Timestamp } from "@talktalk/protocol";

import { StoreError } from "./errors.ts";
import { WITHHELD, withhold } from "./persist-filter.ts";
import type { Registry } from "./registry.ts";
import type { Sql } from "./sql.ts";
import type { AuditEntry } from "./types.ts";

export interface WriteScope {
  readonly sql: Sql;
  readonly registry: Registry;
  readonly commandId: string | null;
  readonly actor: string;
  readonly at: Timestamp;
  readonly nowMs: number;
  readonly newId: <P extends IdPrefix>(prefix: P) => Id<P>;
  readonly bootId: string | null;
}

export const json = (value: unknown): string => JSON.stringify(value ?? null);

/** Insert one audit row. Any string a persist filter flags is stored as `[withheld]`, its path in refs. */
export function insertAudit(scope: WriteScope, entry: AuditEntry): number {
  const filters = scope.registry.persistFilters();
  const withheld: string[] = [];
  const text = (value: string | null | undefined, path: string): string | null => {
    const safe = withhold(filters, value ?? null, path, withheld);
    return typeof safe === "string" ? safe : null;
  };
  const actor = text(scope.actor, "actor") ?? WITHHELD;
  const fields = [
    text(entry.entity, "entity"),
    text(entry.id, "id"),
    text(entry.from, "from"),
    text(entry.to, "to"),
    text(entry.reason, "reason"),
  ];
  const decider = text(entry.decider, "decider") ?? WITHHELD;
  const refs = withhold(filters, entry.refs ?? {}, "refs", withheld);
  const row = scope.sql.writeReturning(
    "audit.insert",
    `INSERT INTO audit (seq, at, command_id, actor, entity, entity_id, from_state, to_state, reason, decider, refs)
     VALUES ((SELECT COALESCE(MAX(seq), 0) + 1 FROM audit), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
    scope.at,
    scope.commandId,
    actor,
    fields[0] ?? WITHHELD,
    fields[1] ?? WITHHELD,
    fields[2] ?? null,
    fields[3] ?? null,
    fields[4] ?? null,
    decider,
    json(withheld.length === 0 ? refs : { refs, withheld }),
  );
  if (row === undefined) throw new StoreError("handler_failed", "audit insert returned no sequence");
  return row.num("seq");
}
