import { mkdtempSync, rmSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { isIdOf, type AttemptId } from "@talktalk/protocol";

import { digest } from "./digest.ts";
import type { Candidate } from "./domain/done-guard.ts";
import { gitOperation, type GitRoot } from "./git-identity.ts";
import { git, tryGit } from "./git.ts";
import { readRegular } from "./regular-file.ts";

// Never run clean/smudge drivers or normalize bytes. Build a private index
// from the tracked and non-ignored paths, including staged additions.
async function rawTree(root: GitRoot, env: Record<string, string>) {
  const path = typeof root === "string" ? root : root.worktreePath;
  const listed = await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const entries: string[] = [];
  for (const name of new TextDecoder("utf-8", { fatal: true }).decode(listed).split("\0")) {
    if (!name) continue;
    const file = join(path, name);
    if (!file.startsWith(path + "/")) throw new Error("Unstable path");
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (realpathSync(dirname(file)) !== dirname(file)) throw new Error("Unstable path");
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error("Unsupported candidate entry");
    const data = stat.isSymbolicLink() ? readlinkSync(file, { encoding: "buffer" }) : readRegular(file, stat);
    const mode = stat.isSymbolicLink() ? "120000" : stat.mode & 0o100 ? "100755" : "100644";
    const oid = (await git(root, ["hash-object", "-w", "--no-filters", "--stdin"], env, data)).toString().trim();
    entries.push(mode + " " + oid + "\t" + name + "\0");
  }
  await git(root, ["update-index", "-z", "--index-info"], env, Buffer.from(entries.join("")));
  return (await git(root, ["write-tree"], env)).toString().trim();
}

export const makeCandidate = gitOperation(buildCandidate);
async function buildCandidate(
  path: GitRoot,
  attemptId: AttemptId,
  n: number,
  targetBranch: string,
  expected: Awaited<ReturnType<typeof digest>>,
): Promise<Candidate> {
  if (!isIdOf("attempt", attemptId) || !Number.isSafeInteger(n) || n < 1) throw new Error("Invalid candidate");
  await git(path, ["check-ref-format", "refs/heads/" + targetBranch]);
  const pin = "refs/talktalk/candidates/" + attemptId + "/" + n;
  const target = "refs/talktalk/targets/" + attemptId + "/" + n;
  const rev = async (ref: string) => (await git(path, ["rev-parse", "--verify", ref + "^{commit}"])).toString().trim();
  if (!(await tryGit(path, ["show-ref", "--verify", "--quiet", target])).ok) {
    await git(path, [
      "fetch",
      "--no-tags",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      "--refmap=",
      "origin",
      "refs/heads/" + targetBranch + ":" + target,
    ]);
  }
  const targetSha = await rev(target);
  const check = async () => {
    const actual = await digest(path);
    if (actual.headSha !== expected.headSha || actual.dirtyDigest !== expected.dirtyDigest)
      throw new Error("Candidate changed");
  };
  await check();
  const temp = mkdtempSync(join(tmpdir(), "candidate-"));
  try {
    const index = join(temp, "index");
    const env = { GIT_INDEX_FILE: index };
    const tree = await rawTree(path, env);
    // Same parent and tree yield the same object after a crash or duplicate trigger.
    const date = (await git(path, ["show", "-s", "--format=%cI", expected.headSha])).toString().trim();
    const identity = {
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
      GIT_AUTHOR_NAME: "talktalk",
      GIT_COMMITTER_NAME: "talktalk",
      GIT_AUTHOR_EMAIL: "dispatch@example.invalid",
      GIT_COMMITTER_EMAIL: "dispatch@example.invalid",
    };
    const candidateSha = (
      await git(path, ["commit-tree", tree, "-p", expected.headSha, "-m", "Dispatch candidate"], {
        ...env,
        ...identity,
      })
    )
      .toString()
      .trim();
    await check();
    if (
      !(await tryGit(path, ["update-ref", "--no-deref", pin, candidateSha, "0".repeat(40)])).ok &&
      (await rev(pin)) !== candidateSha
    )
      throw new Error("Candidate pin collision");
    return { ...expected, targetSha, candidateSha };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
