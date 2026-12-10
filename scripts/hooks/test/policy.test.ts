import { expect, test } from "bun:test";

import { blockedShellReason, isGatedPath, patchFiles, statusPaths } from "../policy.ts";

test.each([
  ["git commit --no-verify -m 'x'", true],
  ["git commit -n -m x", true],
  ["git commit -anm 'wip'", true],
  ["git -C repo commit -n", true],
  ["git add . && git commit -nm x", true],
  ["LEFTHOOK=0 git commit -m x", true],
  ["git -c core.hooksPath=/dev/null commit -m x", true],
  ["git config core.hooksPath .nohooks", true],
  ["git push --no-verify", true],
  ["git commit -m 'mention -n and --no-verify in the message'", false],
  ["git commit -m x -- file-n.txt", false],
  ["git commit -am 'feat: x'", false],
  ["git commit -F msg.txt", false],
  ["git log -n 3", false],
  ["echo --no-verify", false],
  ["bun run check:fast", false],
])("%s blocked: %p", (command, blocked) => {
  expect(blockedShellReason(command) !== undefined).toBe(blocked);
});

test("the block reason tells the agent what to do instead", () => {
  expect(blockedShellReason("git commit -n")).toContain("run `bun run check:fast`, fix what fails");
});

test.each([
  ["apps/core/src/main.ts", true],
  ["packages/protocol/src/index.ts", true],
  ["scripts/gate", true],
  [".claude/settings.json", true],
  ["package.json", true],
  ["Cargo.lock", true],
  ["docs/dev/README.md", false],
  ["apps/core/README.md", false],
  ["design/system/status.json", false],
  ["openspec/changes/x/proposal.md", false],
  ["spikes/s3/main.ts", false],
])("%s gates the stop hook: %p", (file, gated) => {
  expect(isGatedPath(file)).toBe(gated);
});

test("statusPaths reads porcelain -z output including renames", () => {
  expect(statusPaths(" M apps/a.ts\0?? docs/b.md\0R  new.ts\0old.ts\0")).toEqual(["apps/a.ts", "docs/b.md", "new.ts"]);
});

test("patchFiles reads Codex apply_patch headers", () => {
  const patch = [
    "*** Begin Patch",
    "*** Update File: apps/a.ts",
    "@@",
    "*** Add File: b.ts",
    "*** Update File: c.ts",
    "*** Move to: d.ts",
    "*** End Patch",
  ].join("\n");
  expect(patchFiles(patch, "/repo")).toEqual(["/repo/apps/a.ts", "/repo/b.ts", "/repo/c.ts", "/repo/d.ts"]);
});
