// Repository files from git (tracked + untracked, .gitignore respected). Walking the tree with a
// glob instead would descend into node_modules/ and target/ (gigabytes) and time out.
import { existsSync } from "node:fs";
import path from "node:path";

export function repoFiles(root: string, pathspecs: readonly string[]): string[] {
  const result = Bun.spawnSync(["git", "ls-files", "--cached", "--others", "--exclude-standard", "--", ...pathspecs], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error(`git ls-files failed: ${result.stderr.toString()}`);
  return result.stdout
    .toString()
    .split("\n")
    .filter((file) => file.length > 0 && existsSync(path.join(root, file)));
}
