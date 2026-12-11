// The classifier (spec "Risk classification and tiers"): runs every rule of the table over a
// normalized action and collects reasons, the owner-only flag and the first deny rule. Pure code; a
// matcher that throws propagates, and the pipeline turns that into an owner decision (INV-AUTHZ-004).
import { tierOf, type RiskId, type Tier } from "@talktalk/protocol";

import { Redactor } from "../../secrets/redaction.ts";
import type { Action, Reason } from "../action.ts";
import { wrappedCommand } from "./argv.ts";
import type { Rule, RuleContext } from "./rule.ts";
import { RULES } from "./table.ts";

const REASON_ORDER: readonly Reason[] = [
  "scope",
  "external",
  "irreversible",
  "credential",
  "trust_config",
  "interpreter",
];

/** The S5 hard list: any of these sends the action to the owner, always (INV-AUTHZ-001). */
export const S5_REASONS: readonly RiskId[] = ["external", "irreversible", "credential", "trust_config"];

export interface Classification {
  readonly reasons: readonly Reason[];
  /** Ids of the classify / owner rules that matched. */
  readonly ruleIds: readonly string[];
  /** An owner-effect rule matched (sandbox widening). */
  readonly ownerOnly: boolean;
  /** The first hard-deny rule that matched. */
  readonly denyRuleId?: string;
  readonly tier: Tier;
}

const isRisk = (reason: Reason): reason is RiskId => reason !== "interpreter";

export const risksOf = (reasons: readonly Reason[]): RiskId[] => reasons.filter(isRisk);
export const hasS5 = (reasons: readonly string[]): boolean =>
  reasons.some((reason) => S5_REASONS.some((s5) => s5 === reason));

/** Wrapped commands are classified too (`env X=1 git push` is external), up to this depth. */
const MAX_WRAPPERS = 4;

export function classify(action: Action, ctx: RuleContext, rules: readonly Rule[] = RULES): Classification {
  const reasons = new Set<Reason>();
  const ruleIds: string[] = [];
  let ownerOnly = false;
  let denyRuleId: string | undefined;
  let current: Action | undefined = action;
  for (let depth = 0; current !== undefined && depth <= MAX_WRAPPERS; depth += 1) {
    for (const rule of rules) {
      if (!rule.match(current, ctx)) continue;
      if (rule.effect === "deny") {
        denyRuleId ??= rule.id;
        continue;
      }
      if (!ruleIds.includes(rule.id)) ruleIds.push(rule.id);
      if (rule.effect === "owner") ownerOnly = true;
      for (const reason of rule.reasons) reasons.add(reason);
    }
    const inner: string[] | undefined = current.kind === "exec" ? wrappedCommand(current.argv) : undefined;
    current = inner === undefined ? undefined : { ...current, argv: inner };
  }
  const ordered = REASON_ORDER.filter((reason) => reasons.has(reason));
  const base = { reasons: ordered, ruleIds, ownerOnly, tier: tierOf(risksOf(ordered)) };
  return denyRuleId === undefined ? base : { ...base, denyRuleId };
}

/** A secret detector over C3's redactor (patterns plus registered exact values); oversize text counts as secret. */
export function secretScanner(redactor: Redactor = new Redactor()): (text: string) => boolean {
  return (text) => {
    try {
      return redactor.text(text) !== text;
    } catch {
      return true;
    }
  };
}
