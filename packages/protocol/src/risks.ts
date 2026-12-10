// Risk ids, tiers and the owner's decisions (spec "Risk tiers and owner offers"; INV-AUTHZ-001).
// Imports nothing outside states/risks/guard/notify/parity.

export const RISKS = {
  scope: { tier: 1 },
  external: { tier: 2 },
  irreversible: { tier: 3 },
  credential: { tier: 3 },
  trust_config: { tier: 3 },
} as const satisfies Readonly<Record<string, { readonly tier: 1 | 2 | 3 }>>;

export type RiskId = keyof typeof RISKS;
export type Tier = 1 | 2 | 3;
export const RISK_IDS: readonly RiskId[] = Object.keys(RISKS).filter(isRiskId);

export function isRiskId(value: string): value is RiskId {
  return Object.hasOwn(RISKS, value);
}

export const DECISIONS = ["allow_once", "allow_for_task", "deny"] as const;
export type Decision = (typeof DECISIONS)[number];

/** Highest tier among `risks`; an empty list is tier 1 (nothing above scope). */
export function tierOf(risks: readonly RiskId[]): Tier {
  let tier: Tier = 1;
  for (const risk of risks) if (RISKS[risk].tier > tier) tier = RISKS[risk].tier;
  return tier;
}

/** The decisions the owner is offered: tier 3 never offers `allow_for_task`. */
export function offersFor(risks: readonly RiskId[]): readonly Decision[] {
  return tierOf(risks) === 3 ? ["allow_once", "deny"] : ["allow_once", "allow_for_task", "deny"];
}

/** Whether `decision` is one of the approval's `offers` (else the answer is `not_permitted`). */
export function answerAllowed(offers: readonly Decision[], decision: Decision): boolean {
  return offers.includes(decision);
}
