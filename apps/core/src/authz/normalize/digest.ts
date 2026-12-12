// Content digests for interpreter actions (design.md D4; spec "Content digest for interpreter and
// script actions"; RC8). Owner decision 2026-12-11 (cross-review round 3 F4, F5): only the form
// `sh|bash|node|bun|python3 <file>` has a digest — SHA-256 over the sorted `[key, sha256(content)]`
// of the worktree file and the absence of the runner config that could inject code beside it
// (`bunfig.toml` for bun, `sitecustomize.py` / `usercustomize.py` next to a python script). If such a
// config exists, or the file is outside the worktree or unreadable, the digest is null, which never
// matches a grant, so the action goes to the owner. Imports inside the file are not bound (a stated
// limitation). Nothing is executed.
import { createHash } from "node:crypto";

import { inside } from "../paths.ts";
import type { InterpreterTarget } from "../rules/interpreters.ts";
import { canonical, type NormalizeContext } from "./fs.ts";

const ABSENT = "absent";

const sha256 = (content: Uint8Array | string): string => createHash("sha256").update(content).digest("hex");
const relative = (file: string, worktree: string): string =>
  file === worktree ? "." : file.slice(worktree.length + 1);

/** Runner config that would run code beside the file (absolute paths); each must be absent. */
function configs(runner: string, cwd: string, scriptDir: string, worktree: string): string[] {
  if (runner === "bun") return [`${cwd}/bunfig.toml`, `${worktree}/bunfig.toml`];
  if (runner === "python3") return [`${scriptDir}/sitecustomize.py`, `${scriptDir}/usercustomize.py`];
  return [];
}

/** `sha256:<hex>` over the code an interpreter action runs, or `null` when it is not bound. */
export function contentDigest(
  target: InterpreterTarget,
  cwd: string,
  ctx: NormalizeContext,
  /** Real path the runner resolved to through PATH (round 5 F7); part of the digest. */
  runner?: string,
): string | null {
  if (target.type !== "file") return null;
  const file = canonical(target.file, cwd, ctx.fs);
  if (!inside(file, ctx.worktree)) return null;
  const content = ctx.fs.readFile(file);
  if (content === undefined) return null;
  const entries = new Map([[relative(file, ctx.worktree), sha256(content)]]);
  for (const config of configs(target.runner, cwd, file.slice(0, file.lastIndexOf("/")), ctx.worktree)) {
    const path = canonical(config, "/", ctx.fs);
    if (!inside(path, ctx.worktree) || ctx.fs.realpath(path) !== undefined) return null;
    entries.set(relative(path, ctx.worktree), ABSENT);
  }
  const sorted = [...entries].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `sha256:${sha256(JSON.stringify([target.runner, runner ?? null, sorted]))}`;
}
