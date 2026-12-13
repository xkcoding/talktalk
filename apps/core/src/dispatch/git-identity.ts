import { lstatSync, realpathSync, readdirSync } from "node:fs";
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

const statAt = (file: string) => lstatSync(file, { throwIfNoEntry: false });

function regularIfPresent(file: string) {
  const stat = statAt(file);
  if (stat && !stat.isFile()) throw new Error("Unsafe Git storage");
}

// Git follows alternates transitively. Reject even an empty file or dangling link.
// Walk without following symlinks and reject FIFOs before asking Git to open them.
function inspectTree(root: string, objects = false) {
  const stat = statAt(root);
  if (!stat) return;
  if (!stat.isDirectory()) throw new Error("Unsafe Git storage");
  const stack = [root];
  for (let dir = stack.pop(); dir; dir = stack.pop()) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile()) continue;
      if (!entry.isDirectory() || (objects && /^[0-9a-f]{2}$/i.test(basename(dir))))
        throw new Error("Unsafe Git storage");
      stack.push(join(dir, entry.name));
    }
  }
  if (objects && statAt(join(root, "info", "alternates"))) throw new Error("Unsafe Git storage");
}
function checkStorage(common: string, admin: string) {
  inspectTree(join(common, "objects"), true);
  for (const dir of new Set([common, admin])) {
    inspectTree(join(dir, "refs"));
    for (const file of ["packed-refs", "HEAD", "index"]) regularIfPresent(join(dir, file));
  }
}

// The two directories come from the attempt record. Never discover them via lane files.
export function pinned(root: GitRoot) {
  if (typeof root === "string") {
    const dir = join(root, ".git");
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("Worktree identity required");
    if (stat) checkStorage(dir, dir);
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
  checkStorage(common, admin);
  regularIfPresent(join(common, "refs", "heads", branch));
  check(join(path, ".git"), "gitdir: " + admin);
  check(join(admin, "commondir"), "../..");
  check(join(admin, "gitdir"), join(path, ".git"));
  check(join(admin, "HEAD"), "ref: refs/heads/" + branch);
  return { GIT_DIR: admin, GIT_COMMON_DIR: common, GIT_WORK_TREE: path };
}
