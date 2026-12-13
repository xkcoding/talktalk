import { lstatSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";

import { fields, s, type Infer } from "@talktalk/protocol";

import { readRegular } from "./regular-file.ts";

export const laneFields = {
  gitCommonDir: fields.absPath,
  worktreeAdminDir: fields.absPath,
  worktreePath: fields.absPath,
  branch: s.string({ min: 1, max: 255 }),
};
export const laneIdentity = s.object(laneFields);
export type GitLane = Infer<typeof laneIdentity>;
export type GitRoot = string | GitLane;

function check(file: string, expected: string) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 8192 || readRegular(file, stat).toString() !== expected + "\n")
    throw new Error("Worktree identity changed");
}

// The two directories come from the attempt record. Never discover them via lane files.
export function pinned(root: GitRoot) {
  if (typeof root === "string") {
    const dir = join(root, ".git");
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("Worktree identity required");
    return { GIT_DIR: dir, GIT_COMMON_DIR: dir, GIT_WORK_TREE: root };
  }
  const { worktreePath: path, worktreeAdminDir: admin, gitCommonDir: common, branch } = root;
  if (
    realpathSync(path) !== path ||
    realpathSync(admin) !== admin ||
    realpathSync(common) !== common ||
    lstatSync(join(admin, "config.worktree"), { throwIfNoEntry: false }) ||
    admin !== join(common, "worktrees", basename(path))
  )
    throw new Error("Worktree identity changed");
  check(join(path, ".git"), "gitdir: " + admin);
  check(join(admin, "commondir"), "../..");
  check(join(admin, "gitdir"), join(path, ".git"));
  check(join(admin, "HEAD"), "ref: refs/heads/" + branch);
  return { GIT_DIR: admin, GIT_COMMON_DIR: common, GIT_WORK_TREE: path };
}
