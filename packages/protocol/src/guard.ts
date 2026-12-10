// The transition guard (spec "Transition guard", INV-PROTOCOL-003): a state change is accepted only
// if `(entity, from, to)` is listed in the table. Reducers apply state changes only through it.
// Parameters are plain strings because states arrive from rows and frames at run time; anything
// outside the table is rejected like an unlisted pair.
import { stateSpec } from "./states.ts";

/** Structurally a `ProtocolError` (errors.ts) with code `invalid_transition`. */
export interface TransitionError {
  readonly code: "invalid_transition";
  readonly message: string;
  readonly retryable: false;
  readonly details: { readonly entity: string; readonly id: string; readonly from: string; readonly to: string };
}

export type TransitionResult = { readonly ok: true } | { readonly ok: false; readonly error: TransitionError };

export function transition(entity: string, id: string, from: string, to: string): TransitionResult {
  const spec = stateSpec(entity, from);
  if (spec !== undefined && from !== to && spec.to.includes(to)) return { ok: true };
  return {
    ok: false,
    error: {
      code: "invalid_transition",
      message: `${entity} ${id}: ${from} -> ${to} is not an allowed transition`,
      retryable: false,
      details: { entity, id, from, to },
    },
  };
}

/** A state with no outgoing transition. Unknown states are not terminal (they are not states). */
export function isTerminal(entity: string, state: string): boolean {
  const spec = stateSpec(entity, state);
  return spec !== undefined && spec.to.length === 0;
}
