// Per-state notification rules (spec "Notification semantics per state"). The core raises a
// notification candidate only when `notifies` is true (INV-NOTIFY-003, owned by `attention`).
import { stateSpec, type Notify, type PredicateId } from "./states.ts";

export interface NotifyContext {
  /** The row's reason, if any. */
  readonly reason?: string;
  /** Predicates that currently hold (e.g. `ci_green` when the pull request's CI is green). */
  readonly holds?: ReadonlySet<PredicateId>;
}

/** The declared rule of one state; `never` for anything not in the table. */
export function notifyRule(entity: string, state: string): Notify {
  return stateSpec(entity, state)?.notify ?? "never";
}

/** Whether a row in `(entity, state)` with this context may notify the owner. */
export function notifies(entity: string, state: string, context: NotifyContext = {}): boolean {
  const rule = notifyRule(entity, state);
  if (rule === "never" || rule === "always") return rule === "always";
  const byReason = context.reason !== undefined && (rule.onlyReasons ?? []).includes(context.reason);
  const byPredicate = (rule.onlyWhen ?? []).some((predicate) => context.holds?.has(predicate) === true);
  return byReason || byPredicate;
}
