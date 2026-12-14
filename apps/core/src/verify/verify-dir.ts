import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  lstatSync,
  constants,
  copyFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { basename, join } from "node:path";

import { pinned, type GitRoot } from "../dispatch/git-identity.ts";
import { git } from "../dispatch/git.ts";

async function cloneIgnored(source: GitRoot, dir: string) {
  const from = typeof source === "string" ? source : source.worktreePath;
  const files = await git(source, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard"]);
  for (const name of new TextDecoder("utf8", { fatal: true }).decode(files).split("\0")) {
    if (!name) continue;
    if (name.split("/").some((part) => !part || part === ".." || part.toLowerCase() === ".git"))
      throw Error("Unsafe ignored path");
    const src = join(from, name),
      dest = join(dir, name);
    if (!lstatSync(src).isFile() || realpathSync(src) !== src) continue;
    let parent = dir;
    for (const part of name.split("/").slice(0, -1)) {
      parent = join(parent, part);
      if (!existsSync(parent)) mkdirSync(parent);
      if (!lstatSync(parent).isDirectory()) throw Error("Unsafe clone destination");
    }
    if (!existsSync(dest)) copyFileSync(src, dest, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);
  }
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
        if (cloneFrom) await cloneIgnored(cloneFrom, dir);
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
        return { dir, temp, gitAccess, ignoredFilesReused: cloneFrom !== undefined, dispose };
      } catch (error) {
        await dispose();
        throw error;
      }
    },
  };
}
