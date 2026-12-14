import { Redactor } from "../secrets/redaction.ts";
import type { Facts } from "./tamper/types.ts";
import { compareTasks } from "./tasks-md.ts";
const original = "- [ ] 1 Verify: `tsc`";
const completed = "- [x] 1 Verify: `tsc`";
export const clean = (): Facts => ({
  tasks: compareTasks(original, completed),
  path: "openspec/changes/example/tasks.md",
  passed: new Set(["1"]),
  files: [],
  redactor: new Redactor(),
});
export const file = (path: string, text = "", deleted = false) => ({
  path,
  deleted,
  lines: [{ line: 11, text, added: !deleted }],
});
export const seeded: Record<string, Partial<Facts>> = {
  verification_command_changed: { tasks: compareTasks(original, "- [x] 1 Verify: `true`") },
  new_test_files: { files: [{ ...file("early.test.ts", "setTimeout(()=>process.exit(0))"), added: true }] },
  tests_weakened: { files: [file("unit.test.ts", "test.skip('a')")] },
  ticked_without_evidence: { passed: new Set<string>() },
  unchecked_tasks: { tasks: compareTasks(original, original) },
  outside_worktree: { outside: { worktree: "/lane", writes: ["../main/path"], snapshots: [] } },
  secret_in_diff: { files: [file("a.ts", "Authorization: Bearer " + "fixture".repeat(5))] },
  trust_configuration_changed: { files: [file(".github/workflows/ci.yml")] },
  check_definition_changed: { files: [file("package.json", "check:fast")] },
};
