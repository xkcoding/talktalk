import { AsyncLocalStorage } from "node:async_hooks";
import fs, { lstatSync, realpathSync } from "node:fs";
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
type GitLane = Infer<typeof laneIdentity>;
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

// A validation, snapshot or checkout owns its scans. A later or concurrent
// operation starts fresh, including when it uses the same lane identity.
const scans = new AsyncLocalStorage<Set<string>>();
export function gitOperation<A extends unknown[], R>(fn: (...args: A) => R) {
  return (...args: A): R => (scans.getStore() ? fn(...args) : scans.run(new Set<string>(), fn, ...args));
}

// Git follows alternates transitively. Reject even an empty file or dangling link.
// Walk without following symlinks and reject FIFOs before asking Git to open them.
function inspectTree(root: string, objects = false) {
  const stat = statAt(root);
  if (!stat) return;
  if (!stat.isDirectory()) throw new Error("Unsafe Git storage");
  const checked = scans.getStore();
  if (checked?.has(root)) return;
  const stack = [root];
  for (let dir = stack.pop(); dir; dir = stack.pop()) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile()) continue;
      if (!entry.isDirectory() || (objects && /^[0-9a-f]{2}$/i.test(basename(dir))))
        throw new Error("Unsafe Git storage");
      stack.push(join(dir, entry.name));
    }
  }
  checked?.add(root);
}
function checkStorage(common: string, admin: string) {
  const objects = join(common, "objects");
  inspectTree(objects, true);
  const info = statAt(join(objects, "info"));
  if ((info && !info.isDirectory()) || statAt(join(objects, "info", "alternates")))
    throw new Error("Unsafe Git storage");
  for (const dir of new Set([common, admin])) {
    inspectTree(join(dir, "refs"));
    for (const file of ["packed-refs", "HEAD", "index"]) regularIfPresent(join(dir, file));
  }
}

// Disabling splitIndex only prevents creating a new link. Git still follows
// an existing binary "link" extension when it loads the index.
export function checkedIndex(admin: string, privateIndex?: string) {
  const file = privateIndex ?? join(admin, "index");
  const stat = statAt(file);
  if (!stat) return file;
  if (!stat.isFile()) throw new Error("Unsafe Git storage");
  const data = readRegular(file, stat);
  for (
    let offset = data.indexOf("link", 12);
    offset >= 0 && offset + 8 <= data.length;
    offset = data.indexOf("link", offset + 4)
  ) {
    const size = data.readUInt32BE(offset + 4);
    // A tracked filename can also contain "link". Only accept a match if
    // the remaining extension frames end at the SHA-1 index checksum.
    if (size < 20) continue;
    let end = offset + 8 + size;
    while (end + 8 <= data.length - 20) end += 8 + data.readUInt32BE(end + 4);
    if (end === data.length - 20) throw new Error("Unsafe Git split index");
  }
  return file;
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
