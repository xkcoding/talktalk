import { describe, expect, test } from "bun:test";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const DESIGN_DIR = path.join(REPO_ROOT, "design");

function runDesignLint(extraArgs: readonly string[]): { exitCode: number; output: string } {
  const res = Bun.spawnSync(["bun", "scripts/lint.ts", ...extraArgs], {
    cwd: DESIGN_DIR,
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  return {
    exitCode: res.exitCode,
    output: `${res.stdout.toString()}\n${res.stderr.toString()}`,
  };
}

describe("product design lint scan", () => {
  test("reports every token, status, and icon violation on the bad fixture", () => {
    const res = runDesignLint(["--root=../apps/shell/test/fixtures"]);
    expect(res.exitCode).not.toBe(0);
    for (const ruleId of [
      "raw-color",
      "raw-duration",
      "raw-easing",
      "raw-spring",
      "private-token",
      "status-tone",
      "status-primitive",
      "status-literal",
      "icon-source",
      "icon-morph",
    ]) {
      expect(res.output).toContain(ruleId);
    }
  });

  test("passes cleanly on all real product sources under apps/shell/src", () => {
    const res = runDesignLint(["--root=../apps/shell/src"]);
    expect(res.exitCode).toBe(0);
  });
});
