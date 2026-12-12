import { s } from "@talktalk/protocol";

import type { Registry } from "../store/registry.ts";
import { recordTableSql } from "../store/schema.ts";
import type { ReadContext, RecordOp, StateRow } from "../store/types.ts";
import { jsonFields } from "./records.ts";

const KIND = "notification_ci.observation";
const schema = s.object({ state: s.string({ max: 128 }), outcome: s.string({ max: 32 }), event: s.int({ min: 1 }) });
export function registerCiObservations(registry: Registry): void {
  registry.registerMigrations("notification_ci", [{ version: 1, sql: recordTableSql("notification_ci") }]);
  registry.registerRecordKind({ kind: KIND, table: "notification_ci" });
}
export function ciOutcome(row: StateRow): string {
  if (row.reason === "ci_failed") return "failed";
  const pr = s.object({ ci: s.string({ max: 32 }) }).decode(row.fields["pr"]);
  return pr.ok ? pr.value.ci : "unknown";
}
/** Remember the last notifying outcome; callbacks expose no previous field values. */
export function observeCi(ctx: ReadContext, row: StateRow): { event: number; writes: readonly RecordOp[] } {
  const id = `${row.entity}:${row.id}`;
  const record = ctx.record(KIND, id);
  const previous = record ? schema.decode(record.fields) : undefined;
  const outcome = ciOutcome(row);
  const changed =
    !previous?.ok ||
    previous.value.state !== row.state ||
    (["green", "failed"].includes(outcome) && previous.value.outcome !== outcome);
  const event = changed ? row.version : previous.value.event;
  if (!changed) return { event, writes: [] };
  const fields = jsonFields({ state: row.state, outcome, event });
  const op: RecordOp = record
    ? {
        op: "update",
        kind: KIND,
        id,
        expectedVersion: record.version,
        fields,
        decider: "rule:notification_ci.observation",
      }
    : { op: "insert", kind: KIND, id, fields, decider: "rule:notification_ci.observation" };
  return { event, writes: [op] };
}
