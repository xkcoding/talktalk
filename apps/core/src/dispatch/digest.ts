import { createHash } from "node:crypto";
import {
  type Stats,
  openSync,
  closeSync,
  fstatSync,
  constants,
  readFileSync,
  readlinkSync,
  lstatSync,
  realpathSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { git } from "./git.ts";

export function readRegular(file: string, stat: Stats) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = fstatSync(fd);
    if (!actual.isFile() || actual.dev !== stat.dev || actual.ino !== stat.ino) throw new Error("Unstable file");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function digest(root: string) {
  const headSha = git(root, ["rev-parse", "HEAD"]).toString().trim();
  const status = git(root, ["status", "--porcelain=v2", "-z", "--untracked-files=all"]);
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
    const file = join(root, entry.slice(start));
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
