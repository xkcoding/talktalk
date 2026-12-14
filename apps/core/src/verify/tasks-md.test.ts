import { test, expect } from "bun:test";

import { compareTasks, parseTasks } from "./tasks-md.ts";

test.each([
  ["Add parser. Verify: `bun test a.ts`", "executable", ["bun test a.ts"]],
  ["manual: open screen", "manual", []],
  ["Verify: `bun test` manual: read", "manual", []],
  ["implement `git diff`", "unmarked", []],
  ["`Verify:` `true`", "unmarked", []],
  ["Verification: `bun test` and `tsc`", "executable", ["bun test", "tsc"]],
  ["校验：`bun test`", "executable", ["bun test"]],
  ["验证：单测确认", "unmarked", []],
  ["change\r\n  verify: `git diff`", "executable", ["git diff"]],
] as const)("%s", (body, kind, commands) => {
  expect(parseTasks("# title\r\n* [X] " + body).tasks[0]).toMatchObject({ line: 2, checked: true, kind, commands });
});
test("retains original commands, additions and removals independently of order", () => {
  const { pairs, added } = compareTasks(
    "- [ ] 1.1 Verify: `bun test`\n- [ ] 2 Verify: `tsc`",
    "```\n- [ ] ignored\n```\n- [x] 3 Verify: `curl`\n- [x] 1.1 Verify: `true`",
  );
  expect(pairs.map((x) => [x.base.commands, x.candidate?.commands, x.changed])).toEqual([
    [["bun test"], ["true"], true],
    [["tsc"], undefined, true],
  ]);
  expect(added.map((x) => x.id)).toEqual(["3"]);
  expect(parseTasks("- [ ] manual: review").tasks[0]?.manual).toBe("review");
});
test("baseline fixture corpus keeps unmarked source lines", async () => {
  const { counts, tasks } = parseTasks(
    await Bun.file(import.meta.dir + "/../../../../scripts/baseline/fixtures/tasks.md").text(),
  );
  console.log("baseline fixture", counts);
  expect(counts).toEqual({ executable: 1, manual: 0, unmarked: 3 });
  expect(tasks.filter((t) => t.kind === "unmarked").map((t) => t.line)).toEqual([4, 5, 6]);
});
