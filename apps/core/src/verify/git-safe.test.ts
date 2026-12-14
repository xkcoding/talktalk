import { test, expect } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { git } from "../dispatch/git.ts";
import { gitFixture } from "./git-fixture.ts";
import { safeGit } from "./git-safe.ts";

test("INV-FINAL-002 hooks, fsmonitor, filter and signing configuration cannot run", async () => {
  const { repo, lane } = await gitFixture();
  const sentinel = repo + "-planted";
  const hook = join(lane.gitCommonDir, "hooks/pre-commit");
  writeFileSync(hook, "#!/bin/sh\ntouch '" + sentinel + "'\nexit 1\n", { mode: 0o755 });
  for (const [key, value] of [
    ["core.fsmonitor", hook],
    ["filter.bad.clean", hook],
    ["commit.gpgSign", "true"],
  ] as const)
    await git(repo, ["config", key, value]);
  writeFileSync(join(lane.worktreePath, ".gitattributes"), "* filter=bad\n");
  writeFileSync(join(lane.worktreePath, "openspec/notes"), "example");
  const safe = safeGit(lane);
  await safe.status();
  await safe.stage(["openspec/notes"]);
  const tip = await safe.commit("test: local fixture");
  expect(await safe.head()).toBe(tip);
  expect(existsSync(sentinel)).toBe(false);
  for (const branch of ["main", "--force", "+change/example", ":change/example", "change/other"]) {
    expect(await safe.push(tip, branch).catch((err: unknown) => err)).toBeInstanceOf(Error);
    expect(() => safeGit({ ...lane, branch })).toThrow();
  }
  expect(await safe.push("--delete").catch((err: unknown) => err)).toBeInstanceOf(Error);
  expect(await safe.remoteTip()).toBeUndefined();
}, 30000);
