// Unavailable means not allowed (spec "Unavailable means not allowed"; INV-AUTHZ-004).
import { describe, expect, test } from "bun:test";

import type { Action } from "../action.ts";
import type { Rule } from "../rules/rule.ts";
import { RULES } from "../rules/table.ts";
import { execAction, mandateWith } from "../testing/builders.ts";
import { decide } from "./decide.ts";

/** A mandate and an action that would be allowed (exact template argv) if nothing failed. */
const ALLOWED = execAction(["wc", "-l", "README.md"]);
const HELD = mandateWith({ exec: { allow: [ALLOWED.argv], deny: [] } });

/** The table plus a rule whose matcher throws for the allowed action only (its fixtures still pass). */
const throwing: Rule = {
  id: "fault.throws",
  effect: "classify",
  reasons: ["scope"],
  matches: "fault injection",
  source: "test",
  match: (action) => {
    if (action.argv.join(" ") === ALLOWED.argv.join(" ")) throw new Error("injected classifier fault");
    return action.argv[0] === "fault";
  },
  fixtures: { positive: [execAction(["fault"])], negative: [execAction(["ls"])] },
};

const [first] = RULES;
if (first === undefined) throw new Error("empty rule table");
const unloadable: readonly Rule[] = [...RULES, { ...first, fixtures: { positive: [], negative: [] } }];

describe("INV-AUTHZ-004 classification errors go to the owner", () => {
  test("the control: without a fault the action is allowed", () => {
    expect(decide({ action: ALLOWED, mandate: HELD })).toMatchObject({ outcome: "allow" });
  });

  test.each([
    {
      name: "classifier exception",
      input: { action: ALLOWED, mandate: HELD, rules: [...RULES, throwing] },
      code: "classifier_failed",
    },
    {
      name: "unknown action kind",
      input: { action: { ...ALLOWED, kind: "teleport" }, mandate: HELD },
      code: "unknown_kind",
    },
    {
      name: "malformed action",
      input: { action: { ...ALLOWED, argv: "git diff" }, mandate: HELD },
      code: "malformed_action",
    },
    {
      name: "normalizer error",
      input: { action: { ok: false, error: { code: "unterminated_quote", detail: "x" } }, mandate: HELD },
      code: "unterminated_quote",
    },
    {
      name: "missing mandate field",
      input: { action: ALLOWED, mandate: { ...HELD, scope: undefined } },
      code: "mandate_unreadable",
    },
    { name: "no mandate", input: { action: ALLOWED, mandate: undefined }, code: "mandate_unreadable" },
    {
      name: "rule-set load failure",
      input: { action: ALLOWED, mandate: HELD, rules: unloadable },
      code: "rule_set_unavailable",
    },
    { name: "empty rule set", input: { action: ALLOWED, mandate: HELD, rules: [] }, code: "rule_set_unavailable" },
  ])("INV-AUTHZ-004: $name yields owner with reason classification_error", ({ input, code }) => {
    expect(decide(input)).toMatchObject({
      outcome: "owner",
      reasons: ["classification_error"],
      decider: { kind: "error", code },
      options: ["allow_once", "deny"],
    });
  });

  test("INV-AUTHZ-004: a normalized action wrapped in the normalizer's result is decided normally", () => {
    const action: Action = ALLOWED;
    expect(decide({ action: { ok: true, action }, mandate: HELD })).toMatchObject({ outcome: "allow" });
  });
});
