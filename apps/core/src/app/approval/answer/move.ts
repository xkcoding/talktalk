import type { StateRow, Change } from "../../../store/types.ts";
export function move(
  row: StateRow,
  state: string,
  decider: string,
  reason: string | null = null,
): Extract<Change, { op: "update" }> {
  return {
    op: "update",
    entity: row.entity,
    id: row.id,
    expectedVersion: row.version,
    state,
    reason,
    decider,
    refs: {
      action: row.fields["auditAction"] ?? row.fields["action"] ?? null,
      requestKey: row.fields["requestKey"] ?? null,
    },
  };
}
export function failed(row: StateRow, reason: string) {
  return move(row, "delivery_failed", "code:relay." + reason, "agent_disconnected");
}
