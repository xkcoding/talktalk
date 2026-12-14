import { createHash } from "node:crypto";
import { readlinkSync, lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

import { gitOperation, type GitRoot } from "./git-identity.ts";
import { git } from "./git.ts";
import { readRegular } from "./regular-file.ts";

export const digest = gitOperation(readDigest);
async function readDigest(root: GitRoot) {
  const headSha = (await git(root, ["rev-parse", "HEAD"])).toString().trim();
  const status = await git(root, [
    "status",
    "--porcelain=v2",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=all",
  ]);
  const entries = new TextDecoder("utf-8", { fatal: true }).decode(status).split("\0");
  const hash = createHash("sha256").update(headSha).update(status);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    // Fixed metadata columns precede the verbatim path, which may include spaces and newlines.
    let fields = entry.startsWith("1 ") ? 8 : entry.startsWith("2 ") ? 9 : entry.startsWith("? ") ? 1 : 0;
    if (!fields) throw new Error("Unresolved worktree");
    let start = 0;
    while (fields-- > 0) start = entry.indexOf(" ", start) + 1;
    if (entry.startsWith("2 ")) i++;
    const file = join(typeof root === "string" ? root : root.worktreePath, entry.slice(start));
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) {
      hash.update("deleted");
      continue;
    }
    if (realpathSync(dirname(file)) !== dirname(file)) throw new Error("Unstable path");
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error("Unsupported dirty entry");
    hash.update(
      createHash("sha256")
        .update(stat.isSymbolicLink() ? readlinkSync(file, { encoding: "buffer" }) : readRegular(file, stat))
        .digest(),
    );
  }
  return { headSha, dirtyDigest: "sha256:" + hash.digest("hex") };
}
