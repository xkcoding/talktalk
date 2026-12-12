import { describe, expect, test } from "bun:test";

import { formatArgvLines, parseArgvLines } from "../../src/settings/template-model.ts";

// Review finding 4: allow, deny and prefix rules are argv arrays; editing a template must not move
// argument boundaries. Whatever the editor shows parses back to the same arrays.
const RULES: readonly (readonly string[])[] = [
  ["tool", "/a b"],
  ["git", "commit", "-m", "two  spaces"],
  ["echo", ""],
  ["say", 'it"s'],
  ["printf", "a\tb", "c\\d"],
  ["plain", "args", "only"],
];

describe("template argv rules round-trip exactly", () => {
  test("format then parse returns the same arrays", () => {
    expect(parseArgvLines(formatArgvLines(RULES))).toEqual(RULES.map((r) => Array.from(r)));
  });

  test("plain rules still read as plain words", () => {
    expect(formatArgvLines([["git", "status"]])).toBe("git status");
    expect(parseArgvLines("git   diff --stat\n\n  bun test  ")).toEqual([
      ["git", "diff", "--stat"],
      ["bun", "test"],
    ]);
  });
});
