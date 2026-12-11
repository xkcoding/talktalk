// Where a mandate lives (INV-AUTHZ-003): in its subject's state row, field `mandate`, so it is written
// by the same `commit()` as the task itself and its version is compare-and-set with that row. The
// store only holds rows of protocol entities and the protocol has no `mandate` entity (see README).
import type { TaskId } from "@talktalk/protocol";

import type { AuditEntry, JsonObject, ReadContext, StateRow } from "../../store/types.ts";
import { decodeMandate, type Mandate } from "./model.ts";

export const MANDATE_FIELD = "mandate";

/** The mandate stored on `row`; missing, malformed or out-of-bounds data is `undefined` (fail closed). */
export function mandateOf(row: StateRow | undefined): Mandate | undefined {
  return row === undefined ? undefined : decodeMandate(row.fields[MANDATE_FIELD]);
}

export const readMandate = (ctx: ReadContext, taskId: TaskId): Mandate | undefined =>
  mandateOf(ctx.get("task", taskId));

export const mandateJson = (mandate: Mandate): JsonObject => mandate;

/** The audit row every mandate version change writes (`v<n>` → `v<n+1>`). */
export function mandateAudit(
  mandate: Mandate,
  from: number | null,
  reason: string,
  decider: string,
  refs: JsonObject,
): AuditEntry {
  return {
    entity: "mandate",
    id: mandate.id,
    from: from === null ? null : `v${from}`,
    to: `v${mandate.version}`,
    reason,
    decider,
    refs: { taskId: mandate.subject.id, ...refs },
  };
}

/**
 * What the dispatch transaction (C11) adds for a new mandate: the task row's `fields` entry and the
 * creation audit row naming the owner action and the template version.
 */
export function mandateCreation(mandate: Mandate): { readonly fields: JsonObject; readonly audit: AuditEntry } {
  return {
    fields: { [MANDATE_FIELD]: mandateJson(mandate) },
    audit: mandateAudit(mandate, null, "created", "owner", {
      grantedBy: mandate.grantedBy.ref,
      templateId: mandate.template.id,
      templateVersion: mandate.template.version,
      intent: mandate.intent,
      coverageGaps: mandate.coverageGaps,
    }),
  };
}
