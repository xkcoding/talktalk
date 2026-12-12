import { describe, expect, test } from "bun:test";
import path from "node:path";

import { classify, secretScanner } from "./classify.ts";
import { renderRules } from "./render.ts";
import { exec, FIXTURE_SCOPE, kind, type Rule } from "./rule.ts";
import { fixtureContext, RULES, ruleSetProblems } from "./table.ts";

const ctx = fixtureContext(secretScanner());
const RULES_MD = path.join(import.meta.dir, "RULES.md");

describe("rule table fixtures", () => {
  test.each(RULES.map((rule) => ({ id: rule.id, rule })))(
    "$id has positive and negative rows that behave",
    ({ rule }) => {
      expect(rule.fixtures.positive.length).toBeGreaterThan(0);
      expect(rule.fixtures.negative.length).toBeGreaterThan(0);
      expect(ruleSetProblems([rule], ctx)).toEqual([]);
    },
  );

  test("the whole table has unique ids and no fixture problems", () => {
    expect(ruleSetProblems(RULES, ctx)).toEqual([]);
  });

  test("a rule without a positive or a negative fixture is a rule-set problem", () => {
    const [first] = RULES;
    if (first === undefined) throw new Error("empty table");
    const bare: Rule = { ...first, id: "bare", fixtures: { positive: [], negative: [] } };
    expect(ruleSetProblems([bare, bare], ctx)).toEqual([
      "bare: no positive fixture",
      "bare: no negative fixture",
      "bare: duplicate id",
      "bare: no positive fixture",
      "bare: no negative fixture",
    ]);
  });
});

describe("classification and tiers", () => {
  test("an action outside the worktree that pushes has reasons scope and external, tier 2", () => {
    const result = classify(exec("git -C /elsewhere push"), ctx);
    expect(result.reasons).toEqual(["scope", "external"]);
    expect(result.tier).toBe(2);
  });

  test("`security find-generic-password` is credential, tier 3", () => {
    expect(classify(exec("security find-generic-password -s x"), ctx)).toMatchObject({
      reasons: ["credential"],
      tier: 3,
    });
  });

  test("a force push is external and irreversible, tier 3", () => {
    expect(classify(exec("git push --force-with-lease origin change/x"), ctx)).toMatchObject({
      reasons: ["external", "irreversible"],
      tier: 3,
    });
  });

  test("a deny rule is reported separately from reasons; sandbox widening is owner-only", () => {
    expect(classify(exec("sudo ls"), ctx)).toMatchObject({ reasons: [], denyRuleId: "deny.privilege" });
    expect(classify(kind("sandbox_widen"), ctx)).toMatchObject({ ownerOnly: true, reasons: [] });
  });

  test.each([
    { command: "env FOO=1 git push origin main", reasons: ["external", "interpreter"] },
    { command: "nice -n 5 git reset --hard", reasons: ["irreversible", "interpreter"] },
    { command: "timeout 10 security find-generic-password -s x", reasons: ["credential", "interpreter"] },
  ])("the hard list sees through wrappers: $command", ({ command, reasons }) => {
    expect(classify(exec(command, { interpreter: true }), ctx).reasons).toEqual(reasons);
  });

  test("a plain in-scope command has no reasons, tier 1", () => {
    expect(classify(exec("git status"), { ...ctx, scope: FIXTURE_SCOPE })).toMatchObject({ reasons: [], tier: 1 });
  });
});

/** Table cells trimmed and separator rows collapsed, so oxfmt's column alignment does not count. */
const canonical = (markdown: string): string[] =>
  markdown
    .trim()
    .split("\n")
    .map((line) =>
      line.startsWith("|")
        ? line
            .split(/(?<!\\)\|/)
            .map((cell) => (/^\s*:?-+:?\s*$/.test(cell) ? "---" : cell.trim()))
            .join("|")
        : line.trimEnd(),
    );

test("rules/RULES.md is generated from the table", async () => {
  const rendered = renderRules(RULES);
  if (process.env["TT_WRITE_RULES"] === "1") await Bun.write(RULES_MD, rendered);
  expect(canonical(await Bun.file(RULES_MD).text())).toEqual(canonical(rendered));
});
