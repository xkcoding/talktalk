import { join } from "node:path";

import { digest } from "../dispatch/digest.ts";
import { primary, type GitRoot } from "../dispatch/git-identity.ts";
import { git } from "../dispatch/git.ts";
import type { Location } from "../dispatch/rows.ts";
import { detectDefaults } from "./default-checks.ts";
import { sha256 } from "./evidence.ts";
import { runnerInputs } from "./runner-inputs.ts";
import type { FileDelta } from "./tamper/types.ts";
import { verifyDirectories } from "./verify-dir.ts";

// Bound both the child pipes and the accumulated patches. Never classify a prefix.
const limit = 512 * 1024;
const read = (root: GitRoot, args: string[], bytes = limit) => git(root, args, undefined, undefined, bytes);
function changes(patch: string) {
  const lines: FileDelta["lines"] = [];
  let old = 0,
    next = 0;
  for (const raw of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(raw);
    if (header) {
      old = Number(header[1]);
      next = Number(header[2]);
      continue;
    }
    if (!old && !next) continue;
    if (raw.startsWith("-")) lines.push({ line: old++, text: raw.slice(1), added: false });
    else if (raw.startsWith("+")) lines.push({ line: next++, text: raw.slice(1), added: true });
    else if (raw.startsWith(" ")) {
      old++;
      next++;
    }
  }
  return lines;
}
async function diffFiles(repo: GitRoot, base: string, candidate: string) {
  const range = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames"];
  const paths = await read(repo, [...range, "--name-status", "-z", base, candidate, "--"]);
  const list = new TextDecoder("utf8", { fatal: true }).decode(paths).split("\0");
  if (list.length > 2049) throw Error("Too many changed paths");
  let remaining = limit;
  const files: FileDelta[] = [];
  const patches: string[] = [];
  for (let i = 0; i < list.length - 1; i += 2) {
    const path = list[i + 1];
    if (!path) throw Error("Missing diff path");
    const bytes = await read(repo, [...range, "-U0", base, candidate, "--", ":(literal)" + path], remaining);
    remaining -= bytes.length;
    const patch = bytes.toString();
    files.push({ path, added: list[i] === "A", deleted: list[i] === "D", lines: changes(patch) });
    patches.push(patch);
  }
  return { files, diff: patches.join("\n") };
}

export function directories(place: Location, root: string) {
  return verifyDirectories(primary(place), join(root, sha256(place.gitCommonDir).slice(7)));
}
export type Baseline = { root: GitRoot; before: string };
export async function captureCheckouts(roots: GitRoot[]) {
  return Promise.all(roots.map(async (root) => ({ root, before: (await digest(root)).dirtyDigest })));
}
export async function gitInputs(
  place: Location,
  sha: string,
  root: string,
  baseline: Baseline[],
  writes: string[],
  logs: string,
  free = false,
) {
  const repo = primary(place);
  const path = "openspec/changes/" + place.changeId + "/tasks.md";
  const tasks = async (ref: string) => {
    if (free || !(await read(repo, ["ls-tree", "-z", ref, "--", path])).length) return "";
    return (await read(repo, ["show", "--no-ext-diff", "--no-textconv", ref + ":" + path])).toString();
  };
  const baseTasks = await tasks(place.baseSha);
  let candidateTasks = await tasks(sha);
  if (!free && !candidateTasks) {
    const names = (await read(repo, ["ls-tree", "-r", "-z", "--name-only", sha, "--", "openspec/changes/archive"]))
      .toString()
      .split("\0");
    const copies = names.filter((p) => p.endsWith("-" + place.changeId + "/tasks.md"));
    if (copies.length === 1)
      candidateTasks = (await read(repo, ["show", "--no-ext-diff", "--no-textconv", sha + ":" + copies[0]])).toString();
  }
  const delta = await diffFiles(repo, place.baseSha, sha);
  const snapshots = await Promise.all(
    baseline.map(async (entry) => {
      const { root: tree, before } = entry;
      const checkoutPath = typeof tree === "string" ? tree : tree.worktreePath;
      try {
        return { path: checkoutPath, before, after: (await digest(tree)).dirtyDigest };
      } catch {
        return { path: checkoutPath, before, after: "unavailable" };
      }
    }),
  );
  const manager = directories(place, root);
  const base = await manager.checkout(place.baseSha);
  try {
    return {
      ...delta,
      path,
      baseTasks,
      candidateTasks,
      logs,
      free,
      runnerInputs: await runnerInputs(base.dir, delta.files, (name) =>
        read(repo, ["show", "--no-ext-diff", "--no-textconv", sha + ":" + name]),
      ),
      detected: detectDefaults(base.dir),
      outside: { worktree: place.worktreePath, writes, snapshots },
    };
  } finally {
    await base.dispose();
  }
}
