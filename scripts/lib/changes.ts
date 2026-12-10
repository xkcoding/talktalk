// Changed files for the fast gate: committed on this branch (vs. the merge base with main),
// staged, unstaged and untracked.
import { existsSync } from "node:fs";
import path from "node:path";

import { gitLines, ROOT } from "./proc.ts";

async function mergeBase(): Promise<string> {
  for (const ref of ["origin/main", "main"]) {
    const [base] = await gitLines(["merge-base", "HEAD", ref]);
    if (base !== undefined) return base;
  }
  return "HEAD";
}

export async function changedFiles(): Promise<string[]> {
  const base = await mergeBase();
  const lists = await Promise.all([
    gitLines(["diff", "--name-only", "--diff-filter=ACMR", base]),
    gitLines(["diff", "--name-only", "--diff-filter=ACMR", "--cached"]),
    gitLines(["ls-files", "--others", "--exclude-standard"]),
  ]);
  return [...new Set(lists.flat())].filter((file) => existsSync(path.join(ROOT, file))).toSorted();
}
