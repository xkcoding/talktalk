// Session scoping for the stop hook: a snapshot of the dirty code/config files taken when the
// agent session starts, so the stop hook gates only what changed during the session — not other
// agents' uncommitted work in the same tree.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { get } from "./io.ts";
import type { Agent } from "./io.ts";
import { isGatedPath, statusPaths } from "./policy.ts";

/** Path -> content hash ("deleted" when the file is gone). */
export type Fingerprint = Record<string, string>;

/** Files whose content differs from the session baseline (new, changed or deleted since then). */
export function sessionChanges(baseline: Fingerprint, current: Fingerprint): string[] {
  return Object.keys(current)
    .filter((file) => baseline[file] !== current[file])
    .toSorted();
}

export function sessionKey(agent: Agent, payload: unknown): string {
  const id = get(payload, "session_id") ?? get(payload, "conversationId");
  // omp has no session id in its stop payload: one baseline per worktree for omp.
  const raw = typeof id === "string" && id.length > 0 ? `${agent}-${id}` : agent;
  return raw.replace(/[^\w.-]/g, "_");
}

export function stateDir(root: string): string {
  const gitDir = Bun.spawnSync(["git", "rev-parse", "--absolute-git-dir"], { cwd: root, env: process.env })
    .stdout.toString()
    .trim();
  const dir = path.join(gitDir.length > 0 ? gitDir : path.join(root, ".git"), "talktalk-hooks");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function dirtyFingerprint(root: string): Fingerprint {
  const status = Bun.spawnSync(["git", "status", "--porcelain=v1", "-z", "--untracked-files=all"], {
    cwd: root,
    env: process.env,
  });
  const fingerprint: Fingerprint = {};
  for (const file of statusPaths(status.stdout.toString()).filter(isGatedPath)) {
    const absolute = path.join(root, file);
    fingerprint[file] =
      existsSync(absolute) && statSync(absolute).isFile() ? Bun.hash(readFileSync(absolute)).toString(16) : "deleted";
  }
  return fingerprint;
}

export function readBaseline(file: string): Fingerprint | undefined {
  if (!existsSync(file)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof parsed !== "object" || parsed === null) return undefined;
  return Object.fromEntries(
    Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

export function writeBaseline(file: string, fingerprint: Fingerprint): void {
  writeFileSync(file, `${JSON.stringify(fingerprint)}\n`);
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Drops state files of sessions older than a week. */
export function pruneState(dir: string, now: number): void {
  for (const entry of readdirSync(dir)) {
    const file = path.join(dir, entry);
    if (now - statSync(file).mtimeMs > WEEK_MS) rmSync(file, { force: true });
  }
}
