/**
 * What a settings callback reports back to its page: nothing (or null) when the core accepted the
 * command, or the error text when it refused, so the page keeps the operation visibly failed.
 */
export type SettingsOutcome = void | null | { readonly error: string };

/** The report for one command outcome: the formatted error text of a refusal. */
export function outcomeOf(
  outcome: { readonly ok: true } | { readonly ok: false; readonly display: { readonly message: string } },
): SettingsOutcome {
  return outcome.ok ? null : { error: outcome.display.message };
}

export function outcomeError(outcome: SettingsOutcome): string | null {
  return outcome === undefined || outcome === null ? null : outcome.error;
}
