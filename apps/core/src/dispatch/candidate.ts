import { mkdtempSync, rmSync, copyFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isIdOf, type AttemptId } from "@talktalk/protocol";

import { digest } from "./digest.ts";
import type { Candidate } from "./domain/done-guard.ts";
import { git, run } from "./git.ts";

export function makeCandidate(
  path: string,
  attemptId: AttemptId,
  n: number,
  targetBranch: string,
  expected: ReturnType<typeof digest>,
): Candidate {
  if (!isIdOf("attempt", attemptId) || !Number.isSafeInteger(n) || n < 1) throw new Error("Invalid candidate");
  git(path, ["check-ref-format", "refs/heads/" + targetBranch]);
  const pin = "refs/talktalk/candidates/" + attemptId + "/" + n;
  const target = "refs/talktalk/targets/" + attemptId + "/" + n;
  const rev = (ref: string) =>
    git(path, ["rev-parse", "--verify", ref + "^{commit}"])
      .toString()
      .trim();
  if (!run(path, ["git", "show-ref", "--verify", "--quiet", target]).ok) {
    git(path, [
      "fetch",
      "--no-tags",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      "--refmap=",
      "origin",
      "refs/heads/" + targetBranch + ":" + target,
    ]);
  }
  const targetSha = rev(target);
  const check = () => {
    const actual = digest(path);
    if (actual.headSha !== expected.headSha || actual.dirtyDigest !== expected.dirtyDigest)
      throw new Error("Candidate changed");
  };
  check();
  const temp = mkdtempSync(join(tmpdir(), "candidate-"));
  try {
    const index = join(temp, "index");
    const env = { GIT_INDEX_FILE: index };
    const original = git(path, ["rev-parse", "--path-format=absolute", "--git-path", "index"]).toString().trim();
    if (existsSync(original)) copyFileSync(original, index);
    else git(path, ["read-tree", expected.headSha], env);
    git(path, ["add", "--", "."], env);
    const tree = git(path, ["write-tree"], env).toString().trim();
    // Same parent and tree yield the same object after a crash or duplicate trigger.
    const date = git(path, ["show", "-s", "--format=%cI", expected.headSha]).toString().trim();
    const identity = {
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
      GIT_AUTHOR_NAME: "talktalk",
      GIT_COMMITTER_NAME: "talktalk",
      GIT_AUTHOR_EMAIL: "dispatch@example.invalid",
      GIT_COMMITTER_EMAIL: "dispatch@example.invalid",
    };
    const candidateSha = git(path, ["commit-tree", tree, "-p", expected.headSha, "-m", "Dispatch candidate"], {
      ...env,
      ...identity,
    })
      .toString()
      .trim();
    check();
    if (!run(path, ["git", "update-ref", pin, candidateSha, "0".repeat(40)]).ok && rev(pin) !== candidateSha)
      throw new Error("Candidate pin collision");
    return { ...expected, targetSha, candidateSha };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
