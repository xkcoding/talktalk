// The real-sandbox suites (escalation probes, lane profile, membership) only run on macOS; the
// Linux job reports them skipped. This pins that the macOS CI job runs them, and that a change to
// the lanes or the sandbox harness triggers that job (design "Constraints").
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const workflow = fs.readFileSync(path.join(import.meta.dir, "../../../../.github/workflows/ci.yml"), "utf8");

/** The text of one top-level job (`  <name>:` up to the next job). */
function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  if (start < 0) return "";
  const next = workflow.slice(start + 1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
}

describe("INV-SEC-001 the macOS CI job runs the real-sandbox suites", () => {
  test("the macos job runs bun test on the lanes and the sandbox harness", () => {
    // The step may wrap the command (hang diagnostics), so look for it as an executed line: the
    // `run:` value itself or a line of its script, never a comment.
    expect(job("macos")).toMatch(
      /\n {8}(?:run: | {2})bun test apps\/core\/src\/lanes packages\/testkit\/src\/sandbox(?: |\n)/,
    );
  });

  test("a change to the lanes or the sandbox harness triggers the macos job", () => {
    const mac = /\n {12}mac:\n((?: {14}- .*\n)+)/.exec(job("changes"))?.[1] ?? "";
    expect(mac).toContain("- 'apps/core/**'");
    expect(mac).toContain("- 'packages/testkit/**'");
  });
});
