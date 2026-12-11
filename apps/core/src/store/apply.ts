// Applying a transaction's writes plus the transition observers (change core-store-extensions,
// design.md D4; INV-STORE-012). Every write path (commands, outbox results and hooks, timers,
// recovery, store-internal transactions) calls `applyWrites`, so no path can skip an observer.
// Round 0 is the decision's own writes; the transitions of round k go to every observer in round
// k + 1, whose writes are checked like a command's and applied; at most MAX_OBSERVER_ROUNDS rounds.
// Any refusal throws `observer_failed`: the transaction rolls back and nothing is written.
import type { WriteScope } from "./audit.ts";
import { isConstraint, sqliteCode, StoreError, type FailureCode } from "./errors.ts";
import { findSecret } from "./persist-filter.ts";
import type { Transition, TransitionObserver } from "./registry.ts";
import { createReadContext } from "./rows.ts";
import type { ReadContext, Writes } from "./types.ts";
import { validateWrites, writtenKeys } from "./validate.ts";
import { applyWriteSet, type Applied, type InternalWrites } from "./writes.ts";

const MAX_OBSERVER_ROUNDS = 3;

type Observers = readonly { readonly name: string; readonly fn: TransitionObserver }[];

function observerFailed(
  observer: string,
  cause: string,
  extra: Record<string, string> = {},
  error?: unknown,
): StoreError {
  const text = error instanceof Error ? `: ${error.message}` : "";
  return new StoreError(
    "observer_failed",
    `transition observer "${observer}" aborted the commit (${cause})${text}`,
    { observer, cause, ...extra },
    error === undefined ? undefined : { cause: error },
  );
}

/** Validate and persist-filter one observer's writes against the transaction so far. */
function check(scope: WriteScope, ctx: ReadContext, name: string, writes: Writes, seen: Set<string>): void {
  let refused: FailureCode | undefined;
  try {
    refused = validateWrites(ctx, writes, seen)?.code;
  } catch (error) {
    refused = error instanceof StoreError ? error.code : "handler_failed";
  }
  if (refused !== undefined) throw observerFailed(name, refused);
  const field = findSecret(scope.registry.persistFilters(), writes, "");
  if (field !== undefined) throw observerFailed(name, "secret_in_payload", { field });
}

function observe(
  scope: WriteScope,
  observers: Observers,
  transitions: readonly Transition[],
  seen: Set<string>,
): { readonly name: string; readonly writes: Writes }[] {
  const ctx = createReadContext(scope);
  const parts: { readonly name: string; readonly writes: Writes }[] = [];
  for (const transition of transitions) {
    for (const { name, fn } of observers) {
      let writes: Writes | undefined;
      try {
        writes = fn(ctx, transition);
      } catch (error) {
        throw observerFailed(name, "observer_threw", {}, error);
      }
      if (writes === undefined) continue;
      check(scope, ctx, name, writes, seen);
      parts.push({ name, writes });
    }
  }
  return parts;
}

/**
 * Apply one observer's checked writes. A failure while applying them (a module's unique index, a
 * StoreError) is the observer's refusal; an environment failure (I/O, disk full: a non-constraint
 * SQLite code) is rethrown so the writer enters read-only mode as for any commit.
 */
function applyObserved(scope: WriteScope, name: string, writes: Writes): ReturnType<typeof applyWriteSet> {
  try {
    return applyWriteSet(scope, writes);
  } catch (error) {
    const code = sqliteCode(error);
    if (code !== undefined && !isConstraint(error)) throw error;
    throw observerFailed(name, error instanceof StoreError ? error.code : (code ?? "apply_failed"));
  }
}

function combine(parts: readonly Applied[]): Applied {
  return {
    events: parts.flatMap((part) => part.events),
    timers: parts.flatMap((part) => part.timers),
    effects: parts.reduce((sum, part) => sum + part.effects, 0),
    unattended: parts.flatMap((part) => part.unattended),
  };
}

/** Apply validated writes and run the transition observers' rounds in the same transaction. */
export function applyWrites(scope: WriteScope, writes: InternalWrites): Applied {
  const observers = scope.registry.transitionObservers();
  const seen = writtenKeys(writes);
  let step = applyWriteSet(scope, writes);
  const parts = [step.applied];
  for (let round = 1; step.transitions.length > 0 && observers.length > 0; round += 1) {
    if (round > MAX_OBSERVER_ROUNDS) {
      throw observerFailed(observers.map((observer) => observer.name).join(","), "observer_depth");
    }
    const transitions: Transition[] = [];
    for (const { name, writes: observed } of observe(scope, observers, step.transitions, seen)) {
      const applied = applyObserved(scope, name, observed);
      parts.push(applied.applied);
      transitions.push(...applied.transitions);
    }
    step = { applied: combine([]), transitions };
  }
  return combine(parts);
}
