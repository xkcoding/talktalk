// Applying a transaction's writes plus the transition observers (change core-store-extensions,
// design.md D4; INV-STORE-012). Every write path (commands, outbox results and hooks, timers,
// recovery, store-internal transactions) calls `applyWrites`, so no path can skip an observer.
// Round 0 is the decision's own writes; the transitions of round k go to every observer in round
// k + 1, whose writes are checked like a command's and applied; at most MAX_OBSERVER_ROUNDS rounds.
// Any refusal throws `observer_failed`: the transaction rolls back and nothing is written.
import type { WriteScope } from "./audit.ts";
import { StoreError, type FailureCode } from "./errors.ts";
import { findSecret } from "./persist-filter.ts";
import type { Transition, TransitionObserver } from "./registry.ts";
import { createReadContext } from "./rows.ts";
import type { ReadContext, Writes } from "./types.ts";
import { validateWrites, writtenKeys } from "./validate.ts";
import { applyWriteSet, mergeWrites, type Applied, type InternalWrites } from "./writes.ts";

export const MAX_OBSERVER_ROUNDS = 3;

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
): InternalWrites {
  const ctx = createReadContext(scope);
  const parts: Writes[] = [];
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
      parts.push(writes);
    }
  }
  return mergeWrites(...parts);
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
    step = applyWriteSet(scope, observe(scope, observers, step.transitions, seen));
    parts.push(step.applied);
  }
  return combine(parts);
}
