// Meta-test (ADR 0003 §2.4, design.md D9): every registered invariant has a test, unless its owning
// change is still active (pending); every invariant a test names is registered; owners resolve to
// an active or archived OpenSpec change. TT_INVARIANTS_REQUIRE_SLICE=<n> makes every entry of
// slice <= n require a test.
import { expect, test } from "bun:test";
import path from "node:path";

import { checkInvariantRegistry, collectInvariantRefs, repoFiles } from "@talktalk/testkit";

import registry from "../invariants.json" with { type: "json" };
import { checkRegistry, readChanges, requiredSlice } from "./support/registry.ts";

const ROOT = path.resolve(import.meta.dir, "../../..");

test("invariant registry and tests agree", async () => {
  const files = new Map<string, string>();
  for (const file of repoFiles(ROOT, ["apps", "packages", "scripts"])) {
    if (!/\.test\.tsx?$/.test(file) || file.includes("/fixtures/") || file.endsWith("invariants.test.ts")) continue;
    files.set(file, await Bun.file(path.join(ROOT, file)).text());
  }
  const report = checkRegistry(
    registry.invariants,
    files,
    { checkInvariantRegistry, collectInvariantRefs },
    readChanges(ROOT),
    requiredSlice(process.env["TT_INVARIANTS_REQUIRE_SLICE"]),
  );
  if (report.pending.length > 0)
    console.log(`${report.pending.join("\n")}\n${report.pending.length} pending invariant(s)`);
  expect(report.problems).toEqual([]);
});
