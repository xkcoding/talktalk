// The classifier (spec "Risk classification and tiers"): runs every rule of the table over a
// normalized action and collects reasons, the owner-only flag and the first deny rule. Pure code; a
// matcher that throws propagates, and the pipeline turns that into an owner decision (INV-AUTHZ-004).
import { tierOf, type RiskId, type Tier } from "@talktalk/protocol";

import { Redactor } from "../../secrets/redaction.ts";
import type { Action, Reason } from "../action.ts";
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

export function classify(action: Action, ctx: RuleContext, rules: readonly Rule[] = RULES): Classification {
  const reasons = new Set<Reason>();
  const ruleIds: string[] = [];
  let ownerOnly = false;
  let denyRuleId: string | undefined;
  for (const rule of rules) {
    if (!rule.match(action, ctx)) continue;
    if (rule.effect === "deny") {
      denyRuleId ??= rule.id;
      continue;
    }
    ruleIds.push(rule.id);
    if (rule.effect === "owner") ownerOnly = true;
    for (const reason of rule.reasons) reasons.add(reason);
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
