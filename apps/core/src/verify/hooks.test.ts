import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { FinalOptions } from "./final-port.ts";
import { hooksFor, noHooks } from "./hooks.ts";
import type { VerificationSettings } from "./orchestrator.ts";

test("verification and finalize share one inert default", () => {
  const verification = {} satisfies Partial<VerificationSettings>;
  const final = {} satisfies Partial<FinalOptions>;
  for (const settings of [verification, final]) {
    const hooks = hooksFor(settings);
    expect(hooks).toBe(noHooks);
    expect(Object.isFrozen(hooks)).toBe(true);
    expect(hooks.checkStarted()).toBeUndefined();
    expect(hooks.finalStep("archive", "after")).toBeUndefined();
    expect(hooks.archiveProbeInconclusive()).toBe(false);
  }
});

test("production core contains no e2e fault names", () => {
  const root = resolve(import.meta.dir, "..");
  const files = [...new Bun.Glob("**/*.ts").scanSync({ cwd: root })].filter(
    (p) => !p.endsWith(".test.ts") && !p.split("/").includes("fixtures"),
  );
  expect(files).toContain("verify/hooks.ts");
  const names = ["verify.mid_run", "final.after_archive", "final.after_push", "archive.inconclusive"];
  expect(
    files.filter((p) => {
      const source = readFileSync(resolve(root, p), "utf8");
      return names.some((name) => source.includes(name));
    }),
  ).toEqual([]);
}, 60000);
