// Property suites (spec "Critical errors"): INV-AUTHZ-001, -002 and -009 over random actions and
// mandates that allow, prefix-allow, deny and grant those very actions.
import { expect, test } from "bun:test";

import * as fc from "fast-check";

import { matchGrant, matcherFor } from "../grants/match.ts";
import { classify, hasS5, secretScanner } from "../rules/classify.ts";
import { actionArb, mandateArb } from "../testing/arbitraries.ts";
import { grant, mandateWith } from "../testing/builders.ts";
import { decide } from "./decide.ts";

const RUNS = { numRuns: 400, seed: 20_261_210 };
const secretFound = secretScanner();
/** Mandates seeded with the action under test, so every allow path is available to it. */
const pair = actionArb.chain((action) =>
  fc.tuple(fc.constant(action), mandateArb(fc.array(actionArb, { maxLength: 3 }).map((rest) => [action].concat(rest)))),
);

test("INV-AUTHZ-001: an action with any S5 reason or sandbox widening is never allowed or denied, only owner", () => {
  fc.assert(
    fc.property(pair, ([action, mandate]) => {
      const { reasons, ownerOnly } = classify(action, { scope: mandate.scope, grants: mandate.grants, secretFound });
      const decision = decide({ action, mandate });
      if (hasS5(reasons) || ownerOnly || action.kind === "sandbox_widen") expect(decision.outcome).toBe("owner");
      if (decision.outcome === "allow") expect(hasS5(decision.reasons)).toBe(false);
    }),
    RUNS,
  );
});

test("INV-AUTHZ-001: tier 3 never offers allow_for_task", () => {
  fc.assert(
    fc.property(pair, ([action, mandate]) => {
      const decision = decide({ action, mandate });
      if (decision.tier === 3) {
        expect(decision.options).not.toContain("allow_for_task");
        expect(decision.grantPreview).toBeUndefined();
      }
    }),
    RUNS,
  );
});

test("INV-AUTHZ-002: an interpreter action is allowed only by a grant with its identical non-null digest", () => {
  fc.assert(
    fc.property(pair, ([action, mandate]) => {
      const decision = decide({ action, mandate });
      if (!action.interpreter || decision.outcome !== "allow") return;
      expect(decision.decider.kind).toBe("grant");
      const used = mandate.grants.find(
        (held) => held.id === (decision.decider.kind === "grant" ? decision.decider.id : ""),
      );
      expect(action.contentDigest).not.toBeNull();
      expect(used?.matcher).toMatchObject({ type: "exec", digest: action.contentDigest });
    }),
    RUNS,
  );
});

test("INV-AUTHZ-002: a grant never matches the same interpreter argv and cwd with a different digest", () => {
  fc.assert(
    fc.property(actionArb, fc.constantFrom(`sha256:${"c".repeat(64)}`, null), (action, other) => {
      fc.pre(action.interpreter && action.contentDigest !== null);
      const matcher = matcherFor(action);
      if (matcher === undefined) throw new Error("an interpreter with a digest is grantable");
      expect(matchGrant({ ...action, contentDigest: other }, [grant(matcher)])).toBeUndefined();
      expect(
        decide({ action: { ...action, contentDigest: other }, mandate: mandateWith({}, [grant(matcher)]) }).decider
          .kind,
      ).not.toBe("grant");
    }),
    RUNS,
  );
});

test("INV-AUTHZ-009: the same action, mandate version, grants and rule set give the same decision", () => {
  fc.assert(
    fc.property(pair, ([action, mandate]) => {
      const first = decide({ action, mandate });
      expect(decide({ action: structuredClone(action), mandate: structuredClone(mandate) })).toEqual(first);
      expect(first.ruleSetVersion.length).toBeGreaterThan(0);
      expect(first.mandateVersion).toBe(mandate.version);
      expect(first.decider.kind).not.toBe("error");
    }),
    RUNS,
  );
});
