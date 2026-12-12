import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const artifact = (path: string) =>
  readFileSync(new URL(`../../../../openspec/changes/${path}`, import.meta.url), "utf8");
test("notification activation acceptance belongs to C15/C16, including oldest selection and no resolution", () => {
  const c10 = artifact("attention-notifications/specs/attention/spec.md");
  expect(c10.includes("### Requirement: Notification click")).toBe(false);
  const c15 = artifact("notify-when-shell-closed/specs/closed-shell-notifications/spec.md");
  expect(c15).toContain("oldest open item selected");
  expect(c15).toContain("SHALL NOT answer or resolve");
  expect(artifact("slice1-closed-loop-e2e/tasks.md")).toContain("notification activation");
});
