import { test, expect } from "bun:test";

import * as fc from "fast-check";

import { planChecks, project } from "./checklist.ts";
import { attempts } from "./classify.ts";
import { defaultsFor } from "./default-checks.ts";
const defaults = defaultsFor([], "repo", "example", [{ command: "tsc", source: "owner" }]);
const run = (exit: number) =>
  attempts(() =>
    Promise.resolve([{ command: "tsc", phase: "check", durationMs: 2, denials: 0, output: "", exit, timedOut: false }]),
  );
test("INV-VERIFY-001 review tasks never become passes", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom("prose", "manual: read", "Verify: `curl x`", "Verify: `tsc` `other`"), { minLength: 1 }),
      fc.constantFrom(0, 1, 127, -1),
      async (texts, exit) => {
        const base = texts.map((t, i) => "- [ ] " + i + " " + t).join("\n");
        const plan = planChecks(base, base, defaults);
        const { checklist, passed } = project(plan, await run(exit));
        expect(passed.size).toBe(0);
        expect(checklist.machineChecked).toBe(0);
        expect(checklist.unchecked.length).toBe(texts.length);
      },
    ),
  );
});
test("INV-VERIFY-004 candidate additions, edits and removals never choose commands", async () => {
  const plan = planChecks(
    "- [ ] 1 Verify: `bun test`\n- [ ] 2 Verify: `tsc`",
    "- [x] 1 Verify: `true`\n- [x] 3 Verify: `echo`",
    defaults,
  );
  expect(plan.commands).toEqual(["bun test", "tsc"]);
  const { checklist } = project(plan, await run(0));
  expect(checklist.added[0]?.status).toBe("added_by_agent_not_run");
  expect(checklist.unchecked).toEqual(["1"]);
  expect(checklist.total).toBe(2);
});
test("three checked of twelve despite green defaults", async () => {
  const base = Array.from({ length: 12 }, (_, i) => "- [ ] " + i + (i < 3 ? " Verify: `tsc`" : " prose")).join("\n");
  const plan = planChecks(base, base, defaults);
  expect(plan.commands).toEqual(["tsc"]);
  const { checklist } = project(plan, await run(0));
  expect(checklist).toMatchObject({
    machineChecked: 3,
    total: 12,
    status: "passed_with_review_items",
    notices: ["confirm_default_checks"],
  });
  expect(checklist.rows.filter((t) => t.status === "needs_owner_review")).toHaveLength(9);
});
