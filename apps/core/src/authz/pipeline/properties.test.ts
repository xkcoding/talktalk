// Structural properties over random actions and mandates that allow, prefix-allow, deny and grant
// those very actions: tier-3 options, digest-bound grant matching and determinism. The S5 and
// interpreter properties use an independent oracle through normalize() (oracle.test.ts, review #12).
import { expect, test } from "bun:test";

import * as fc from "fast-check";

import { matchGrant, matcherFor } from "../grants/match.ts";
import { actionArb, mandateArb } from "../testing/arbitraries.ts";
import { grant, mandateWith } from "../testing/builders.ts";
import { decide } from "./decide.ts";

const RUNS = { numRuns: 400, seed: 20_261_210 };
/** Mandates seeded with the action under test, so every allow path is available to it. */
const pair = actionArb.chain((action) =>
  fc.tuple(fc.constant(action), mandateArb(fc.array(actionArb, { maxLength: 3 }).map((rest) => [action].concat(rest)))),
);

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
