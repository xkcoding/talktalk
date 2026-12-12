// The decision pipeline (overview §2.7; design.md D1, D6; spec "Deterministic decisions without a
// model"): a pure function of the normalized action, the mandate (version and grants) and the rule set.
// Order: (1) classification errors, unknown kinds, unreadable mandates, an unusable rule set → owner;
// (2) any S5 reason or an owner rule → owner; (3) an unconfirmed (inferred) mandate → owner;
// (4) a hard-deny rule or the mandate's deny list → deny; (5) an exact grant, or an exact scope match
// with no scope reason → allow; (6) anything else → owner with reason scope.
import { offersFor, type Decision as OwnerOption, type Tier } from "@talktalk/protocol";

import { decodeAction, isActionKind, type Action, type Reason } from "../action.ts";
import { describeMatcher, matchGrant, matcherFor } from "../grants/match.ts";
import { decodeMandate, mandateAuthorizes, type GrantMatcher, type Mandate } from "../mandate/model.ts";
import { inside } from "../paths.ts";
import { classify, hasS5, risksOf, secretScanner, type Classification } from "../rules/classify.ts";
import { vettedPrefix } from "../rules/readonly.ts";
import type { Rule, RuleContext } from "../rules/rule.ts";
import { fixtureContext, RULE_SET_VERSION, RULES, ruleSetProblems } from "../rules/table.ts";

export type Outcome = "allow" | "deny" | "owner";
export type DecisionReason = Reason | "sandbox_widen" | "classification_error" | "unconfirmed_intent";

export type Decider =
  | { readonly kind: "rule"; readonly id: string }
  | { readonly kind: "grant"; readonly id: string }
  | { readonly kind: "pending_owner" }
  | { readonly kind: "error"; readonly code: string };

export interface Decision {
  readonly outcome: Outcome;
  readonly reasons: readonly DecisionReason[];
  readonly tier: Tier;
  readonly decider: Decider;
  /** Owner options (empty unless outcome is owner); `decision-relay` intersects them with the agent's. */
  readonly options: readonly OwnerOption[];
  /** The exact grant "Allow for task" would create (present iff that option is offered). */
  readonly grantPreview?: { readonly matcher: GrantMatcher; readonly text: string };
  /** Reason text sent to the agent on deny. */
  readonly denyMessage?: string;
  /** Rules that matched (audit). */
  readonly ruleIds: readonly string[];
  readonly ruleSetVersion: string;
  readonly mandateVersion: number | null;
}

export interface DecideInput {
  /** An `Action` or the normalizer's `Normalized` result (a classification error goes to the owner). */
  readonly action: unknown;
  /** The subject's mandate as stored; decoded here, so missing or malformed data goes to the owner. */
  readonly mandate: unknown;
  /** Test seam for rule-set faults; defaults to the table. */
  readonly rules?: readonly Rule[];
  /** Secret detector (C3 redactor with injected exact values); defaults to patterns only. */
  readonly secretFound?: (text: string) => boolean;
}

const ERROR_OPTIONS: readonly OwnerOption[] = ["allow_once", "deny"];
/** Round 5 F5: an unvetted environment is never allowed automatically, by grant or scope. */
const ENVIRONMENT_RULE = "scope.environment";
const valid = new WeakMap<readonly Rule[], boolean>();

function ruleSetUsable(rules: readonly Rule[], secretFound: (text: string) => boolean): boolean {
  const known = valid.get(rules);
  if (known !== undefined) return known;
  let usable: boolean;
  try {
    usable = rules.length > 0 && ruleSetProblems(rules, fixtureContext(secretFound)).length === 0;
  } catch {
    usable = false;
  }
  valid.set(rules, usable);
  return usable;
}

/** The action to decide, or why there is none (a normalizer error, an unknown kind, a malformed value). */
function asAction(value: unknown): Action | { readonly error: string } {
  if (typeof value !== "object" || value === null) return { error: "not_an_action" };
  const ok: unknown = Reflect.get(value, "ok");
  if (ok === false) {
    const failure: unknown = Reflect.get(value, "error");
    const code: unknown = typeof failure === "object" && failure !== null ? Reflect.get(failure, "code") : undefined;
    return { error: typeof code === "string" ? code : "normalize_failed" };
  }
  const candidate: unknown = ok === true ? Reflect.get(value, "action") : value;
  const kind: unknown =
    typeof candidate === "object" && candidate !== null ? Reflect.get(candidate, "kind") : undefined;
  if (!isActionKind(kind)) return { error: "unknown_kind" };
  return decodeAction(candidate) ?? { error: "malformed_action" };
}

const startsWith = (argv: readonly string[], prefix: readonly string[]): boolean =>
  prefix.length > 0 && prefix.length <= argv.length && prefix.every((word, i) => argv[i] === word);
const equal = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && startsWith(a, b);

/** The mandate rule that allows an in-scope action with no reasons, if any (INV-AUTHZ-007). */
function scopeRule(action: Action, mandate: Mandate, classification: Classification): string | undefined {
  if (classification.reasons.includes("scope")) return undefined;
  const { scope } = mandate;
  switch (action.kind) {
    case "exec":
      if (action.interpreter) return undefined; // interpreters: only a grant with the same digest (INV-AUTHZ-002)
      // A content read below a directory is never allowed automatically (follow-up to round 3).
      if (action.recursiveRead !== false) return undefined;
      // Rounds 3–4 (owner decision 2026-12-11): an exact argv allows only a vetted program
      // (rules/readonly.ts) whose options all parse with its grammar, none naming a file.
      if (action.readOnly === true && scope.exec.allow.some((argv) => equal(action.argv, argv))) {
        return "mandate.exec.allow";
      }
      if (
        inside(action.cwd, scope.worktree) &&
        action.readOnly === true &&
        scope.prefixAllowlist.some((prefix) => vettedPrefix(prefix) && startsWith(action.argv, prefix))
      ) {
        return "mandate.prefix-allowlist";
      }
      return undefined;
    case "write":
    case "create":
    case "delete":
    case "move":
      return action.paths.length > 0 ? "mandate.write-paths" : undefined;
    case "network":
      return classification.reasons.includes("external") ? undefined : "mandate.network-hosts";
    default:
      return undefined;
  }
}

/** A grant could cure this: no inherent S5 reason (only an unlisted destination), tier ≤ 2, an exact matcher. */
function grantPreview(action: Action, classification: Classification): Decision["grantPreview"] {
  if (classification.ownerOnly || classification.tier === 3) return undefined;
  const inherent = classification.ruleIds.some(
    (id) => (id.startsWith("external.") && id !== "external.host-outside-mandate") || id === ENVIRONMENT_RULE,
  );
  if (inherent) return undefined;
  const matcher = matcherFor(action);
  return matcher === undefined ? undefined : { matcher, text: describeMatcher(matcher) };
}

export function decide(input: DecideInput): Decision {
  const rules = input.rules ?? RULES;
  const secretFound = input.secretFound ?? secretScanner();
  const mandate = decodeMandate(input.mandate);
  const base = { ruleSetVersion: RULE_SET_VERSION, mandateVersion: mandate?.version ?? null, ruleIds: [] };
  const error = (code: string): Decision => ({
    ...base,
    outcome: "owner",
    reasons: ["classification_error"],
    tier: 1,
    decider: { kind: "error", code },
    options: ERROR_OPTIONS,
  });
  if (!ruleSetUsable(rules, secretFound)) return error("rule_set_unavailable");
  if (mandate === undefined) return error("mandate_unreadable");
  const action = asAction(input.action);
  if ("error" in action) return error(action.error);
  const ctx: RuleContext = { scope: mandate.scope, grants: mandate.grants, secretFound };
  let classification: Classification;
  try {
    classification = classify(action, ctx, rules);
  } catch {
    return error("classifier_failed");
  }
  const { reasons, tier, ruleIds } = classification;
  const decided = { ...base, ruleIds, tier };
  const owner = (extra: readonly DecisionReason[]): Decision => {
    const all = [...reasons, ...extra.filter((reason) => !reasons.some((have) => have === reason))];
    const preview = grantPreview(action, classification);
    const offers = offersFor(risksOf(reasons)).filter((option) => option !== "allow_for_task" || preview !== undefined);
    const decision: Decision = {
      ...decided,
      outcome: "owner",
      reasons: all,
      decider: { kind: "pending_owner" },
      options: offers,
    };
    return offers.includes("allow_for_task") && preview !== undefined
      ? { ...decision, grantPreview: preview }
      : decision;
  };
  if (hasS5(reasons) || classification.ownerOnly) return owner(classification.ownerOnly ? ["sandbox_widen"] : []);
  if (!mandateAuthorizes(mandate)) return owner(["unconfirmed_intent", "scope"]);
  const denyIndex =
    action.kind === "exec" ? mandate.scope.exec.deny.findIndex((prefix) => startsWith(action.argv, prefix)) : -1;
  const denyId = classification.denyRuleId ?? (denyIndex === -1 ? undefined : `mandate.exec.deny[${denyIndex}]`);
  if (denyId !== undefined) {
    const rule = rules.find((candidate) => candidate.id === denyId);
    const why = rule === undefined ? "the task's deny list" : rule.matches;
    return {
      ...decided,
      outcome: "deny",
      reasons,
      decider: { kind: "rule", id: denyId },
      options: [],
      denyMessage: `Denied by ${denyId}: ${why}.`,
    };
  }
  if (ruleIds.includes(ENVIRONMENT_RULE)) return owner(["scope"]);
  const grant = matchGrant(action, mandate.grants);
  if (grant !== undefined)
    return { ...decided, outcome: "allow", reasons, decider: { kind: "grant", id: grant.id }, options: [] };
  const allowedBy = scopeRule(action, mandate, classification);
  if (allowedBy !== undefined)
    return { ...decided, outcome: "allow", reasons, decider: { kind: "rule", id: allowedBy }, options: [] };
  return owner(["scope"]);
}
