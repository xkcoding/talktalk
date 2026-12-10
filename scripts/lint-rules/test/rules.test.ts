// Self-tests for the talktalk project rules: every rule reports each `/* bad */` line of its
// fixture and nothing in the matching good fixture.
import { expect, test } from "bun:test";
import path from "node:path";

import { checkCssMotion } from "../css-motion.ts";

const ROOT = path.resolve(import.meta.dir, "../../..");
const FIXTURES = path.join(import.meta.dir, "../fixtures");
const OXLINT = path.join(ROOT, "node_modules/.bin/oxlint");

const badLines = (source: string): number[] =>
  source.split("\n").flatMap((line, index) => Array.from(line.matchAll(/\/\* bad \*\//g), () => index + 1));

function lint(file: string): { rule: string; line: number }[] {
  const result = Bun.spawnSync(
    [OXLINT, "-c", path.join(FIXTURES, "fixture.oxlintrc.json"), "--disable-nested-config", "-f", "json", file],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  );
  const report: { diagnostics: { code: string; labels: { span: { line: number } }[] }[] } = JSON.parse(
    result.stdout.toString(),
  );
  return report.diagnostics.map((d) => ({ rule: d.code, line: d.labels[0]?.span.line ?? 0 }));
}

test.each([
  ["no-js-animation", "tsx"],
  ["no-foreign-data-paths", "ts"],
  ["test-determinism", "ts"],
  ["suppression-reason", "ts"],
])("talktalk/%s reports every bad line and nothing else", async (rule, extension) => {
  const bad = path.join(FIXTURES, rule, `bad.${extension}`);
  const found = lint(bad);
  expect(found.map((d) => d.line).toSorted((a, b) => a - b)).toEqual(badLines(await Bun.file(bad).text()));
  expect(new Set(found.map((d) => d.rule))).toEqual(new Set([`talktalk(${rule})`]));
  expect(lint(path.join(FIXTURES, rule, `good.${extension}`))).toEqual([]);
});

test("css motion check reports every bad line and nothing else", async () => {
  const bad = await Bun.file(path.join(FIXTURES, "css-motion/bad.css")).text();
  expect(checkCssMotion(bad).map((f) => f.line)).toEqual(badLines(bad));
  expect(checkCssMotion(await Bun.file(path.join(FIXTURES, "css-motion/good.css")).text())).toEqual([]);
});

test("rule messages say what to do instead", () => {
  const [finding] = checkCssMotion(".a { transition: height 1s; }");
  expect(finding?.message).toContain("Transition only transform/opacity");
});
