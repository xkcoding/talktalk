// Applying a transaction's writes plus the transition observers (change core-store-extensions,
// design.md D4; INV-STORE-012). Every write path (commands, outbox results and hooks, timers,
// recovery, store-internal transactions) calls `applyWrites`, so no path can skip an observer.
// Round 0 is the decision's own writes; the transitions of round k go to every observer in round
// k + 1. Each observer's writes are checked like a command's; then the round's writes are merged and
// applied as one write set, in the order of a single decision, so registration order never changes
// the outcome. At most MAX_OBSERVER_ROUNDS rounds. Any refusal throws `observer_failed`: the
// transaction rolls back and nothing is written.
import type { WriteScope } from "./audit.ts";
import { danglingDependents, type Contribution } from "./dependencies.ts";
import { isConstraint, sqliteCode, StoreError, type FailureCode } from "./errors.ts";
import { findSecret, WITHHELD } from "./persist-filter.ts";
import type { Transition, TransitionObserver } from "./registry.ts";
import { createReadContext } from "./rows.ts";
import type { ReadContext, Writes } from "./types.ts";
import { validateWrites, writtenKeys } from "./validate.ts";
import { applyWriteSet, mergeWrites, type Applied, type InternalWrites } from "./writes.ts";

const MAX_OBSERVER_ROUNDS = 3;

type Observers = readonly { readonly name: string; readonly fn: TransitionObserver }[];

/**
 * The refusal names the observer and a code-defined cause only: an observer's exception text (which
 * may hold anything, including a secret) is never kept. What is kept passes the persist filters.
 */
function observerFailed(
  scope: WriteScope,
  observer: string,
  cause: string,
  extra: Record<string, string> = {},
): StoreError {
  const filters = scope.registry.persistFilters();
  const safe = (text: string) => (filters.some((matches) => matches(text)) ? WITHHELD : text);
  const details = { observer: safe(observer), cause: safe(cause), ...extra };
  return new StoreError(
    "observer_failed",
    `transition observer "${details.observer}" aborted the commit (${details.cause})`,
    details,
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
  if (refused !== undefined) throw observerFailed(scope, name, refused);
  const field = findSecret(scope.registry.persistFilters(), writes, "");
  if (field !== undefined) throw observerFailed(scope, name, "secret_in_payload", { field });
}

type Observed = { readonly name: string; readonly writes: Writes };

function observe(
  scope: WriteScope,
  observers: Observers,
  transitions: readonly Transition[],
  seen: Set<string>,
): Observed[] {
  const ctx = createReadContext(scope);
  const parts: Observed[] = [];
  for (const transition of transitions) {
    for (const { name, fn } of observers) {
      let writes: Writes | undefined;
      try {
        writes = fn(ctx, transition);
      } catch {
        throw observerFailed(scope, name, "observer_threw");
      }
      if (writes === undefined) continue;
      check(scope, ctx, name, writes, seen);
      parts.push({ name, writes });
    }
  }
  return parts;
}

const PROBED = Symbol("probed");

/** Whether `parts` merged apply cleanly, probed in a savepoint that is always rolled back. */
function applies(scope: WriteScope, parts: readonly Observed[]): boolean {
  try {
    scope.sql.db.transaction(() => {
      applyWriteSet(scope, mergeWrites(...parts.map((part) => part.writes)));
      throw PROBED;
    })();
  } catch (error) {
    if (error === PROBED) return true;
    const code = sqliteCode(error);
    if (code !== undefined && !isConstraint(error)) throw error;
    return false;
  }
  return true;
}

/**
 * Leave-one-out over the merged round, so attribution keeps merged semantics (review round 3): the
 * observer whose removal alone lets the rest apply is named; when none or several do (the failure
 * needs a combination), every observer of the round is named.
 */
function culprit(scope: WriteScope, observed: readonly Observed[]): string {
  const all = observed.map((part) => part.name);
  if (observed.length === 1) return all.join(",");
  const blamed = observed.filter((left) =>
    applies(
      scope,
      observed.filter((part) => part !== left),
    ),
  );
  return blamed.length === 1 ? (blamed[0]?.name ?? all.join(",")) : all.join(",");
}

/**
 * Apply one round's checked writes merged into one write set, in a savepoint, so they compose like
 * a single decision (supersede before enqueue) whatever the registration order. A failure while
 * applying them (a module's unique index, a StoreError) is an observer's refusal, named by
 * `culprit` (leave-one-out); an environment failure (I/O, disk full: a non-constraint SQLite code) is rethrown so the
 * writer enters read-only mode as for any commit.
 */
function applyRound(scope: WriteScope, observed: readonly Observed[]): ReturnType<typeof applyWriteSet> {
  const merged = mergeWrites(...observed.map((part) => part.writes));
  try {
    return scope.sql.db.transaction(() => applyWriteSet(scope, merged))();
  } catch (error) {
    const code = sqliteCode(error);
    if (code !== undefined && !isConstraint(error)) throw error;
    const cause = error instanceof StoreError ? error.code : (code ?? "apply_failed");
    throw observerFailed(scope, culprit(scope, observed), cause);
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

/**
 * The checks `commit()` runs on a decision, for store-internal transactions (`Store.transact`):
 * validation (deciders, records, CAS, leases) and persist filters over everything a module could
 * have supplied. Store-written audit rows are filtered by `insertAudit` itself.
 */
export function checkWrites(scope: WriteScope, writes: InternalWrites): void {
  const refused = validateWrites(createReadContext(scope), writes);
  if (refused !== undefined) throw new StoreError(refused.code, refused.message, refused.details);
  const { changes, records, effects, timers, leases, supersede } = writes;
  const field = findSecret(
    scope.registry.persistFilters(),
    { changes, records, effects, timers, leases, supersede },
    "",
  );
  if (field !== undefined) {
    throw new StoreError("secret_in_payload", `refused to persist a secret in ${field}`, { field });
  }
}

/**
 * Deletion safety on the transaction's final state (design.md D1b): `conflict` when the decision is
 * at fault, `observer_failed` when an observer deleted the row or created one of its dependents.
 */
function assertNoDangling(scope: WriteScope, contributions: readonly Contribution[]): void {
  const dangling = danglingDependents(scope, contributions);
  if (dangling === undefined) return;
  const { entity, id, timers, leases, effects, observer } = dangling;
  if (observer !== undefined) throw observerFailed(scope, observer, "conflict", { entity, id });
  throw new StoreError(
    "conflict",
    `${entity}:${id} still has active dependents; disarm, release or supersede them in the same transaction`,
    { entity, id, timers, leases, effects },
  );
}

/**
 * The observers of the last round whose row changes made the transitions left after the cap (a row
 * changes at most once per transaction, so `entity:id` identifies its writer); every observer of that
 * round only when none matches.
 */
function producers(observed: readonly Observed[], transitions: readonly Transition[]): string {
  const rows = new Set(transitions.map((t) => `${t.entity}:${t.id}`));
  const writers = observed.filter((part) =>
    (part.writes.changes ?? []).some((change) => rows.has(`${change.entity}:${change.id}`)),
  );
  return [...new Set((writers.length > 0 ? writers : observed).map((part) => part.name))].join(",");
}

/** Apply validated writes and run the transition observers' rounds in the same transaction. */
export function applyWrites(scope: WriteScope, writes: InternalWrites): Applied {
  const observers = scope.registry.transitionObservers();
  const seen = writtenKeys(writes);
  let step = applyWriteSet(scope, writes);
  const parts = [step.applied];
  const contributions: Contribution[] = [{ observer: undefined, writes }];
  let last: readonly Observed[] = [];
  for (let round = 1; step.transitions.length > 0 && observers.length > 0; round += 1) {
    if (round > MAX_OBSERVER_ROUNDS) throw observerFailed(scope, producers(last, step.transitions), "observer_depth");
    const observed = observe(scope, observers, step.transitions, seen);
    last = observed;
    step = observed.length === 0 ? { applied: combine([]), transitions: [] } : applyRound(scope, observed);
    contributions.push(...observed.map(({ name, writes: part }) => ({ observer: name, writes: part })));
    parts.push(step.applied);
  }
  assertNoDangling(scope, contributions);
  return combine(parts);
}
