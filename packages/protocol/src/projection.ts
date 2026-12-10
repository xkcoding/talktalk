// Projection fields (spec "Projection fields", INV-PROTOCOL-002) and the send-gate precondition
// shape (design.md D18).
import { requestKey, version } from "./fields.ts";
import { isPlainObject, s, type Schema } from "./schema.ts";
import { reasonIds, stateIds, stateSpec, type EntityId } from "./states.ts";

/**
 * Base schema of a row of a state-table entity: `{entity, id, version, asOf, state, since, reason?}`
 * plus `fields`. `reason` must be absent or registered for the row's state.
 */
export function stateRow<E extends EntityId, I, const F extends Readonly<Record<string, Schema<unknown>>>>(
  entity: E,
  id: Schema<I>,
  fields: F,
) {
  const base = s.object({
    ...fields,
    entity: s.literal(entity),
    id,
    version,
    asOf: s.timestamp(),
    state: s.enum(stateIds(entity)),
    since: s.timestamp(),
    reason: s.optional(s.enum(reasonIds(entity))),
  });
  return s.refine(base, (row: unknown) => {
    const state = isPlainObject(row) ? row["state"] : undefined;
    const reason = isPlainObject(row) ? row["reason"] : undefined;
    if (reason === undefined) return undefined;
    const registered = typeof state === "string" ? (stateSpec(entity, state)?.reasons ?? []) : [];
    return typeof reason === "string" && registered.includes(reason)
      ? undefined
      : `reason ${JSON.stringify(reason)} is not registered for ${entity}.${JSON.stringify(state)}`;
  });
}

/**
 * Send-gate preconditions recorded with an outbox effect. The task row `version` is deliberately
 * not part of it: it changes on `waiting_approval <-> running`, which must not supersede a queued
 * answer to another approval of the same attempt.
 */
export const SendPreconditions = s.object({
  controlVersion: s.int({ min: 1 }),
  attemptGeneration: s.int({ min: 1 }),
  mandateVersion: s.int({ min: 0 }),
  approvalState: s.optional(s.enum(stateIds("approval"))),
  questionState: s.optional(s.enum(stateIds("question"))),
  requestKey: s.optional(requestKey),
});
