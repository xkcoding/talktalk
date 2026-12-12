/**
 * What a settings callback reports back to its page: nothing (or null) when the core accepted the
 * command, or the error text when it refused, so the page keeps the operation visibly failed.
 */
export type SettingsOutcome = void | null | { readonly error: string; readonly unknown?: boolean };

/** The report for one command outcome: the formatted error text of a refusal. */
export function outcomeOf(
  outcome:
    | { readonly ok: true }
    | { readonly ok: false; readonly display: { readonly message: string }; readonly deliveryUnknown?: true },
): SettingsOutcome {
  if (outcome.ok) return null;
  // The connection dropped before the result: the write may or may not have landed.
  return outcome.deliveryUnknown === true
    ? { error: outcome.display.message, unknown: true }
    : { error: outcome.display.message };
}

/** True when the outcome of the reported command is not known (no result arrived). */
export function outcomeUnknown(outcome: SettingsOutcome): boolean {
  return outcome !== undefined && outcome !== null && outcome.unknown === true;
}

export function outcomeError(outcome: SettingsOutcome): string | null {
  return outcome === undefined || outcome === null ? null : outcome.error;
}
