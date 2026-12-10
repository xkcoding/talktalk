// Meta-test (ADR 0003 §2.4): every registered invariant has a test, and every invariant a test
// names is registered in packages/protocol/invariants.json.
import { expect, test } from "bun:test";
import path from "node:path";

import { checkInvariantRegistry, collectInvariantRefs, repoFiles } from "@talktalk/testkit";

import registry from "../invariants.json" with { type: "json" };

const ROOT = path.resolve(import.meta.dir, "../../..");

test("invariant registry and tests agree", async () => {
  const files = new Map<string, string>();
  for (const file of repoFiles(ROOT, ["apps", "packages", "scripts"])) {
    if (!/\.test\.tsx?$/.test(file) || file.includes("/fixtures/") || file.endsWith("invariants.test.ts")) continue;
    files.set(file, await Bun.file(path.join(ROOT, file)).text());
  }
  expect(checkInvariantRegistry(registry.invariants, collectInvariantRefs(files))).toEqual([]);
});
