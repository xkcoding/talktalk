import { realpathSync, lstatSync } from "node:fs";

import { RepoRow, fields, type Infer } from "@talktalk/protocol";

import { git } from "../dispatch/git.ts";

export type ChangeList = NonNullable<Infer<typeof RepoRow>["changes"]>;
const directory = "openspec/changes/";
const maxBytes = 1024 * 1024;
const limit = 256;

function committedIds(output: Buffer) {
  const ids = new Set<string>();
  for (const entry of output.toString().split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0 || !entry.startsWith("040000 tree ")) continue;
    const path = entry.slice(tab + 1);
    if (!path.startsWith(directory)) continue;
    const id = path.slice(directory.length);
    if (id !== "archive" && fields.changeId.decode(id).ok) ids.add(id);
  }
  return [...ids].toSorted();
}

function safeRoot(repo: string) {
  if (realpathSync.native(repo) !== repo || !lstatSync(repo + "/.git").isDirectory()) return false;
  const config = lstatSync(repo + "/.git/config", { throwIfNoEntry: false });
  return !config || config.isFile();
}

export async function discover(repo: string, previous?: ChangeList, read = git): Promise<ChangeList | null> {
  try {
    // A registered directory may have been replaced with a symlink since onboarding.
    if (!safeRoot(repo)) return null;
    const head = await read(repo, ["rev-parse", "--verify", "HEAD^{commit}"], undefined, undefined, 128);
    const commitSha = head.toString().trim();
    if (!fields.sha.decode(commitSha).ok) return null;
    if (previous?.commitSha === commitSha) return previous;
    if (!safeRoot(repo)) return null;
    const tree = await read(repo, ["ls-tree", "-z", commitSha, "--", directory], undefined, undefined, maxBytes);
    const ids = committedIds(tree);
    return { ids: ids.slice(0, limit), commitSha, truncated: ids.length > limit };
  } catch {
    // Never expose stale ids after an unsafe path, command failure or output limit.
    return null;
  }
}
