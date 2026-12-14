import { dlopen, FFIType } from "bun:ffi";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  constants,
  copyFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { basename, join } from "node:path";

import { pinned, type GitRoot } from "../dispatch/git-identity.ts";
import { git } from "../dispatch/git.ts";
import { isDefinition } from "./default-checks.ts";

// Only flat, non-executable cache blobs. Never hydrate a package tree, a
// runner config, or a project with tracked configs that can name preloads.
// Darwin sys/fcntl.h and sys/clonefile.h: no path lookup of the source
// after open. fclonefileat exclusively creates one APFS copy-on-write clone.
const noLinks = 0x20000000;
const names = async (root: GitRoot, args: string[]) =>
  new TextDecoder("utf8", { fatal: true }).decode(await git(root, args, undefined, undefined, 512 * 1024)).split("\0");
async function cloneIgnored(repo: GitRoot, sha: string, source: GitRoot, dir: string) {
  if (process.platform !== "darwin") return false;
  const from = typeof source === "string" ? source : source.worktreePath;
  const tracked = await names(repo, ["ls-tree", "-r", "-z", "--name-only", sha]);
  if (tracked.some(isDefinition)) return false;
  const files = await names(source, [
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--",
    "cache",
    "*.cache",
  ]);
  const candidates = files.filter((name) => /^(?:cache|[a-f0-9]{64}\.cache)$/.test(name) && !tracked.includes(name));
  if (!candidates.length) return false;
  const lib = dlopen("/usr/lib/libSystem.B.dylib", {
    fclonefileat: { args: [FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  });
  let reused = false;
  try {
    const target = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | noLinks);
    try {
      for (const name of candidates) {
        const file = await open(join(from, name), constants.O_RDONLY | constants.O_NONBLOCK | noLinks).catch(
          () => undefined,
        );
        if (!file) continue;
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o111) !== 0) continue;
          if (lib.symbols.fclonefileat(file.fd, target.fd, Buffer.from(name + "\0"), 0x0008) === 0) reused = true;
        } finally {
          await file.close();
        }
      }
    } finally {
      await target.close();
    }
  } finally {
    lib.close();
  }
  return reused;
}

// One private root per repository. A detached worktree never borrows the live
// index. Keep its temporary HOME outside the checkout and reap both on restart.
export function verifyDirectories(repo: GitRoot, root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const base = realpathSync(root);
  async function remove(parent: string) {
    const dir = join(parent, "checkout-" + parent.slice(-6));
    if (existsSync(join(dir, ".git"))) await git(repo, ["worktree", "remove", "--force", dir]);
    rmSync(parent, { recursive: true, force: true });
  }
  return {
    async reap() {
      for (const entry of readdirSync(base, { withFileTypes: true })) {
        if (entry.isDirectory() && /^verify-[A-Za-z0-9]{6}$/.test(entry.name))
          await remove(join(base, entry.name)).catch(() => {
            // Leave an unverifiable registration alone and continue with other orphans.
          });
      }
    },
    async checkout(sha: string, cloneFrom?: GitRoot) {
      if (!/^[a-f0-9]{40}$/.test(sha)) throw Error("Invalid candidate");
      const parent = mkdtempSync(join(base, "verify-"));
      const dir = join(parent, "checkout-" + parent.slice(-6)),
        temp = join(parent, "tmp");
      const dispose = () => remove(parent);
      try {
        mkdirSync(temp, { mode: 0o700 });
        await git(repo, ["worktree", "add", "--detach", dir, sha]);
        const ignoredFilesReused = cloneFrom ? await cloneIgnored(repo, sha, cloneFrom, dir) : false;
        // Supply only the detached index/HEAD and objects. Keep the primary
        // config (including any remote credentials), hooks and other worktrees private.
        const common = pinned(repo).GIT_COMMON_DIR;
        const admin = join(common, "worktrees", basename(dir));
        const metadata = join(parent, "git");
        mkdirSync(metadata);
        mkdirSync(join(metadata, "refs"));
        for (const name of ["HEAD", "index"])
          copyFileSync(join(admin, name), join(metadata, name), constants.COPYFILE_EXCL);
        const gitAccess = { metadata, objects: join(common, "objects") };
        return { dir, temp, gitAccess, ignoredFilesReused, dispose };
      } catch (error) {
        await dispose();
        throw error;
      }
    },
  };
}
