import { realpathSync, lstatSync } from "node:fs";

import { RepoRow, fields, type Infer } from "@talktalk/protocol";

import { readGit } from "./git.ts";

export type ChangeList = NonNullable<Infer<typeof RepoRow>["changes"]>;
const directory = "openspec/changes/";
const maxBytes = 32 * 1024 * 1024;
const limit = 256;

// Git compares tree names as if suffixed with '/', so its first 256 entries
// need not be the first 256 change ids. Retain one extra id to prove truncation.
function committedIds() {
  let ids = new Set<string>();
  let tail = "";
  function accept(entry: string) {
    if (entry.length > 1024 * 1024) throw Error("Oversized Git entry");
    const tab = entry.indexOf("\t");
    if (tab < 0 || !entry.startsWith("040000 tree ")) return;
    const path = entry.slice(tab + 1);
    if (!path.startsWith(directory)) return;
    const id = path.slice(directory.length);
    if (id === "archive" || !fields.changeId.decode(id).ok) return;
    ids.add(id);
    if (ids.size > 2 * limit) ids = new Set([...ids].toSorted().slice(0, limit + 1));
  }
  return {
    consume(this: void, chunk: Uint8Array) {
      // Valid ids are ASCII. A one-byte decoding also preserves NUL boundaries.
      const parts = (tail + Buffer.from(chunk).toString("latin1")).split("\0");
      tail = parts.pop() ?? "";
      if (tail.length > 1024 * 1024) throw Error("Oversized Git entry");
      for (const part of parts) accept(part);
    },
    finish() {
      if (tail) throw Error("Incomplete Git output");
      return { ids: [...ids].toSorted().slice(0, limit), truncated: ids.size > limit };
    },
  };
}

function safeRoot(repo: string) {
  if (realpathSync.native(repo) !== repo || !lstatSync(repo + "/.git").isDirectory()) return false;
  const config = lstatSync(repo + "/.git/config", { throwIfNoEntry: false });
  return !config || config.isFile();
}

export async function discover(repo: string, previous?: ChangeList, read = readGit): Promise<ChangeList | null> {
  try {
    // A registered directory may have been replaced with a symlink since onboarding.
    if (!safeRoot(repo)) return null;
    const head = await read(repo, ["rev-parse", "--verify", "HEAD^{commit}"], 128);
    const commitSha = head.toString().trim();
    if (!fields.sha.decode(commitSha).ok) return null;
    if (previous?.commitSha === commitSha) return previous;
    if (!safeRoot(repo)) return null;
    const tree = committedIds();
    await read(repo, ["ls-tree", "-z", commitSha, "--", directory], maxBytes, tree.consume);
    return { commitSha, ...tree.finish() };
  } catch {
    // Never expose stale ids after an unsafe path, command failure or output limit.
    return null;
  }
}
