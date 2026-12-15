import { AsyncLocalStorage } from "node:async_hooks";
import fs, { lstatSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import { fields, s, type Infer } from "@talktalk/protocol";

import { readRegular } from "./regular-file.ts";

export const laneFields = {
  alternatesDigest: s.optional(fields.digest),
  gitCommonDir: fields.absPath,
  worktreeAdminDir: fields.absPath,
  worktreePath: fields.absPath,
  branch: s.string({ min: 1, max: 255 }),
};
export const laneIdentity = s.object(laneFields);
type GitLane = Infer<typeof laneIdentity>;
type Primary = Pick<GitLane, "worktreePath" | "alternatesDigest">;
export type GitRoot = string | GitLane | Primary;
export const primary = (lane: GitLane & { repo: string }): Primary => ({
  worktreePath: lane.repo,
  ...(lane.alternatesDigest ? { alternatesDigest: lane.alternatesDigest } : {}),
});
export const alternatesWarning =
  "Git 对象库引用已改变或无法安全读取。请检查 objects/info/alternates 并恢复派发时的配置。";
export function alternatesState(common: string) {
  const objects = join(common, "objects"),
    info = join(objects, "info");
  for (const path of [common, objects, info]) {
    const stat = statAt(path);
    if (!stat) return undefined;
    if (!stat.isDirectory()) throw new Error(alternatesWarning);
  }
  const file = join(info, "alternates");
  const stat = statAt(file);
  if (!stat) return undefined;
  if (!stat.isFile()) throw new Error(alternatesWarning);
  return "sha256:" + new Bun.CryptoHasher("sha256").update(readRegular(file, stat)).digest("hex");
}
export class GitConfigRefused extends Error {
  override name = "GitConfigRefused";
  readonly key: string;
  constructor(key: string) {
    super("Git configuration refused: " + key);
    this.key = key;
  }
}
const configWarning = "无法安全使用 Git 配置，请检查 ";
export function isGitWarning(value: unknown) {
  return value === alternatesWarning || (typeof value === "string" && value.startsWith(configWarning));
}
export function gitFailure(error: unknown, fallback: string) {
  if (error instanceof GitConfigRefused) return configWarning + error.key + "。";
  return error instanceof Error && error.message === alternatesWarning ? alternatesWarning : fallback;
}

function metadata(file: string) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 8192) throw new Error("Worktree identity changed");
  return readRegular(file, stat).toString();
}
function check(file: string, expected: string) {
  if (metadata(file) !== expected + "\n") throw new Error("Worktree identity changed");
}

// Git selects the worktree by path. Check the inverse mapping after the last
// asynchronous config read, before handing a destructive command to Git.
export function verifyRemoval(common: string, path: string) {
  const admins = join(common, "worktrees");
  const owner = join(admins, basename(path));
  const gitfile = join(path, ".git");
  if (realpathSync(owner) !== owner || realpathSync(path) !== path) throw new Error("Worktree identity changed");
  check(gitfile, "gitdir: " + owner);
  check(join(owner, "gitdir"), gitfile);
  for (const entry of fs.readdirSync(admins, { withFileTypes: true })) {
    const other = join(admins, entry.name);
    if (other === owner || entry.isFile()) continue;
    if (!entry.isDirectory()) throw new Error("Untrusted worktree directory");
    const target = metadata(join(other, "gitdir")).trimEnd();
    if (!target) throw new Error("Ambiguous worktree owner");
    let sibling: string;
    try {
      sibling = realpathSync(resolve(other, target));
    } catch (error) {
      // An unpruned registration can outlive its checkout. The gitdir record itself must be readable.
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
      throw error;
    }
    if (sibling === gitfile) throw new Error("Ambiguous worktree owner");
  }
}

const statAt = (file: string) => lstatSync(file, { throwIfNoEntry: false });

function regularIfPresent(file: string) {
  const stat = statAt(file);
  if (stat && !stat.isFile()) throw new Error("Unsafe Git storage");
}

// A validation, snapshot or checkout owns its scans. A later or concurrent
// operation starts fresh, including when it uses the same lane identity.
type Listing = { ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint; flags: Promise<string[] | null> };
const scans = new AsyncLocalStorage<{ checked: Set<string>; listings: Map<string, Listing> }>();
export function gitOperation<A extends unknown[], R>(fn: (...args: A) => R) {
  return (...args: A): R =>
    scans.getStore() ? fn(...args) : scans.run({ checked: new Set(), listings: new Map() }, fn, ...args);
}

// Consume repository selectors once. The same cwd and explicit Git directory
// are used for both configuration checks and execution.
export function gitInvocation(cwd: string, cmd: readonly string[], env: Record<string, string>) {
  const args: string[] = [];
  let gitDir = env["GIT_DIR"];
  let i = 1;
  for (; i < cmd.length; i++) {
    const arg = cmd[i];
    if (!arg?.startsWith("-")) break;
    if (arg === "--no-pager" || arg === "--version") args.push(arg);
    else if (arg === "-c" || arg === "-C") {
      const value = cmd[++i];
      if (!value) throw new GitConfigRefused("global option");
      if (arg === "-C") cwd = realpathSync(value.startsWith("/") ? value : cwd + "/" + value);
      else args.push(arg, value);
    } else if (arg === "--git-dir" || arg.startsWith("--git-dir=")) {
      if (gitDir || env["GIT_COMMON_DIR"]) throw new GitConfigRefused("global option");
      gitDir = arg === "--git-dir" ? cmd[++i] : arg.slice("--git-dir=".length);
      if (!gitDir) throw new GitConfigRefused("global option");
    } else throw new GitConfigRefused("global option");
  }
  const command = cmd[i];
  args.push(...cmd.slice(i));
  const common = env["GIT_COMMON_DIR"];
  if (common) {
    if (!gitDir) throw new GitConfigRefused("config");
    env["GIT_COMMON_DIR"] = resolve(cwd, common);
    return { cwd, args, common: env["GIT_COMMON_DIR"] };
  }
  if (
    !gitDir &&
    (command === "version" ||
      (command === undefined && args.includes("--version")) ||
      (cwd === "/" && command === "config" && cmd[i + 1] === "--file"))
  )
    return { cwd, args };

  // No search up the tree. Require an explicit admin directory, a checkout
  // root or a bare root and let Git validate it (including gitfiles).
  const root = realpathSync(cwd);
  const entry = join(root, ".git");
  const candidate = gitDir ? resolve(root, gitDir) : statAt(entry) ? entry : root;
  return { cwd, args, candidate, command };
}

export function commonDirectory(dir: string) {
  const link = join(dir, "commondir");
  return statAt(link) ? resolve(dir, metadata(link).trimEnd()) : dir;
}

export async function configOverrides(common: string, list: (file: string) => Promise<string[] | null>) {
  const file = join(common, "config");
  const cache = scans.getStore()?.listings;
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat) {
    cache?.delete(file);
    return [];
  }
  if (!stat.isFile()) throw new GitConfigRefused("config");
  const { ino, size, mtimeNs, ctimeNs } = stat;
  const prior = cache?.get(file);
  if (prior && prior.ino === ino && prior.size === size && prior.mtimeNs === mtimeNs && prior.ctimeNs === ctimeNs)
    return prior.flags;
  const flags = list(file);
  cache?.set(file, { ino, size, mtimeNs, ctimeNs, flags });
  return flags;
}

// Git follows alternates transitively. Reject even an empty file or dangling link.
// Walk without following symlinks and reject FIFOs before asking Git to open them.
function inspectTree(root: string, objects = false) {
  const stat = statAt(root);
  if (!stat) return;
  if (!stat.isDirectory()) throw new Error("Unsafe Git storage");
  const checked = scans.getStore()?.checked;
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
function checkStorage(common: string, admin: string, expected?: string) {
  if (alternatesState(common) !== expected) throw new Error(alternatesWarning);
  inspectTree(join(common, "objects"), true);
  for (const dir of new Set([common, admin])) {
    inspectTree(join(dir, "refs"));
    for (const file of ["packed-refs", "HEAD", "index"]) regularIfPresent(join(dir, file));
  }
}

function rejectSharedIndexes(admin: string) {
  if (fs.readdirSync(admin).some((name) => name.toLowerCase().startsWith("sharedindex.")))
    throw new Error("Unsafe Git split index");
}

// SHA-1 DIRC entries have 40 stat bytes, a 20-byte id and a flags word.
// Walk entries first so a path containing "link" is never an extension.
function extensions(data: Buffer, end: number) {
  if (end < 12 || data.toString("latin1", 0, 4) !== "DIRC") throw new Error("Unsafe Git index");
  const version = data.readUInt32BE(4),
    count = data.readUInt32BE(8);
  if (version < 2 || version > 4) throw new Error("Unsafe Git index version");
  let pos = 12;
  for (let i = 0; i < count; i++) {
    const start = pos;
    if (start + 62 > end) throw new Error("Unsafe Git index entry");
    const extended = data.readUInt16BE(start + 60) & 0x4000;
    if (extended && version === 2) throw new Error("Unsafe Git index flags");
    pos += extended ? 64 : 62;
    // Version 4 prefixes each path suffix with a variable-length strip count.
    if (version === 4) {
      while (pos < end && data.readUInt8(pos) & 0x80) pos++;
      pos++;
    }
    const nul = data.indexOf(0, pos);
    if (nul < 0 || nul >= end) throw new Error("Unsafe Git index path");
    pos = version === 4 ? nul + 1 : start + 8 * Math.ceil((nul + 1 - start) / 8);
  }
  return pos;
}

export function checkedIndex(admin: string, privateIndex?: string) {
  rejectSharedIndexes(admin);
  const file = privateIndex ?? join(admin, "index");
  const stat = statAt(file);
  if (!stat) return file;
  if (!stat.isFile()) throw new Error("Unsafe Git storage");
  const data = readRegular(file, stat);
  const end = data.length - 20;
  let pos = extensions(data, end);
  while (pos + 8 <= end) {
    if (data.toString("latin1", pos, pos + 4) === "link") throw new Error("Unsafe Git split index");
    pos += 8 + data.readUInt32BE(pos + 4);
  }
  if (pos !== end) throw new Error("Unsafe Git index extension boundary");
  return file;
}

// The two directories come from the attempt record. Never discover them via lane files.
export function pinned(root: GitRoot) {
  if (typeof root === "string" || !("worktreeAdminDir" in root)) {
    const repo = typeof root === "string" ? root : root.worktreePath;
    const dir = join(repo, ".git");
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("Worktree identity required");
    if (stat) checkStorage(dir, dir, typeof root === "string" ? undefined : root.alternatesDigest);
    return { GIT_DIR: dir, GIT_COMMON_DIR: dir, GIT_WORK_TREE: repo };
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
  checkStorage(common, admin, root.alternatesDigest);
  rejectSharedIndexes(admin);
  regularIfPresent(join(common, "refs", "heads", branch));
  check(join(path, ".git"), "gitdir: " + admin);
  check(join(admin, "commondir"), "../..");
  check(join(admin, "gitdir"), join(path, ".git"));
  check(join(admin, "HEAD"), "ref: refs/heads/" + branch);
  return { GIT_DIR: admin, GIT_COMMON_DIR: common, GIT_WORK_TREE: path };
}
