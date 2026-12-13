import { test, expect } from "bun:test";
import { mkdirSync, writeFileSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import { naming } from "./dispatch-txn.ts";
import { git, run } from "./git.ts";
import { repository } from "./testing.ts";
import { createTree } from "./worktree.ts";

test.each(["alternates", "alternate pipe", "loose object", "branch", "packed refs", "symlink", "object directory"])(
  "INV-DISPATCH-012 reject unsafe Git storage before running a command: %s",
  (mode) => {
    const { repo, baseSha } = repository();
    const lane = naming(repo, "example", 1);
    expect(createTree({ ...lane, repo, baseSha }).kind).toBe("completed");
    const path = join(
      lane.gitCommonDir,
      mode.startsWith("alternate")
        ? "objects/info/alternates"
        : mode === "branch"
          ? "refs/heads/" + lane.branch
          : mode === "packed refs"
            ? "packed-refs"
            : "objects/aa/" + "b".repeat(38),
    );
    mkdirSync(dirname(path), { recursive: true });
    if (mode === "branch") unlinkSync(path);
    if (mode === "alternates") writeFileSync(path, repo + "\n");
    else if (mode === "symlink") symlinkSync(join(repo, "absent"), path);
    else if (mode === "object directory") mkdirSync(path);
    else expect(Bun.spawnSync(["mkfifo", path]).exitCode).toBe(0);
    // This command needs no objects or refs, so the red test itself cannot hang.
    for (const root of [lane, repo]) expect(() => git(root, ["--version"])).toThrow("Unsafe Git storage");
  },
  30000,
);

test("INV-DISPATCH-012 a synchronous child that exceeds its deadline fails closed", () => {
  const { repo } = repository();
  const result = run(repo, [process.execPath, "-e", "console.log('finished')"], {}, undefined, 1);
  expect(result.interrupted).toBe(true);
  expect(result.ok).toBe(false);
  expect(result.output).toBe("");
});
