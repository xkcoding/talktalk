// Git repositories under the configured search roots: author commits and OpenSpec changes/tasks.
// Only read-only git commands are run (rev-parse, log, worktree list).
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

import { classifyTask, isCheckedTask, isTaskLine, type TaskVerification } from "../lib/classify.ts";
import { expandHome, inWindow, isDir, listDir, type Config, type Window } from "../lib/io.ts";

function git(cwd: string, args: readonly string[]): string[] {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "ignore" });
  if (result.exitCode !== 0) return [];
  return result.stdout
    .toString()
    .split("\n")
    .filter((line) => line.length > 0);
}

export interface RepoCheckout {
  readonly dir: string;
  /** Main repository directory shared by all worktrees of the same repository. */
  readonly canonical: string;
}

/** Every directory holding a `.git` entry (repository or worktree) up to maxDepth below the roots. */
export function discoverCheckouts(config: Config): RepoCheckout[] {
  const found: string[] = [];
  const visit = (dir: string, depth: number) => {
    const names = listDir(dir);
    if (names.includes(".git")) found.push(dir);
    if (depth >= config.repos.maxDepth) return;
    for (const name of names) {
      if (name.startsWith(".") && name !== ".lanes") continue;
      if (name === "node_modules" || name === "target") continue;
      const full = path.join(dir, name);
      if (isDir(full)) visit(full, depth + 1);
    }
  };
  for (const root of config.repos.searchRoots) visit(expandHome(root), 0);
  return found.toSorted().flatMap((dir) => {
    const common = git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"])[0];
    return common === undefined ? [] : [{ dir, canonical: path.dirname(common) }];
  });
}

/** Short public label for a repository: its name under a public prefix, `work-<n>` otherwise. */
export function labelRepos(canonicals: readonly string[], commitsPerRepo: ReadonlyMap<string, number>, config: Config) {
  const prefixes = config.repos.publicPrefixes.map(expandHome);
  const work = canonicals
    .filter((repo) => !prefixes.some((prefix) => repo.startsWith(prefix)))
    .toSorted((a, b) => (commitsPerRepo.get(b) ?? 0) - (commitsPerRepo.get(a) ?? 0) || a.localeCompare(b));
  const labels = new Map<string, string>();
  for (const repo of canonicals) {
    const index = work.indexOf(repo);
    labels.set(repo, index === -1 ? path.basename(repo) : `work-${index + 1}`);
  }
  return labels;
}

/** Author commits in the window per canonical repository; a hash counts once (first repository in path order). */
export function authorCommits(canonicals: readonly string[], config: Config, window: Window) {
  const seen = new Set<string>();
  const perRepo = new Map<string, number>();
  for (const repo of canonicals.toSorted()) {
    const lines = git(repo, [
      "log",
      "--all",
      "--no-merges",
      "-i",
      `--author=${config.authorPattern}`,
      `--since=${config.window.start}`,
      `--until=${config.window.end}`,
      "--format=%H %cI",
    ]);
    let own = 0;
    for (const line of lines) {
      const [hash = "", date = ""] = line.split(" ");
      if (!inWindow(window, date) || seen.has(hash)) continue;
      seen.add(hash);
      own += 1;
    }
    if (own > 0) perRepo.set(repo, own);
  }
  return { total: seen.size, perRepo };
}

export interface ChangeRecord {
  readonly repo: string;
  readonly canonical: string;
  readonly checkout: string;
  readonly name: string;
  readonly archived: boolean;
  readonly date: string;
  readonly dateSource: "archive-prefix" | "git" | "mtime";
  readonly tasks: Record<TaskVerification, number> & { total: number; checked: number };
  readonly needsHuman: boolean;
}

const HUMAN_STEP = /SIT|beta|浏览器|人工|截图|手工|线上|生产|部署|上线|评测集|跑评测|白盒|黑盒/i;

export function summarizeTasks(text: string): { tasks: ChangeRecord["tasks"]; needsHuman: boolean } {
  const lines = text.split("\n").filter(isTaskLine);
  const tasks = { total: lines.length, checked: 0, executable: 0, prose: 0, none: 0 };
  for (const line of lines) {
    tasks[classifyTask(line)] += 1;
    if (isCheckedTask(line)) tasks.checked += 1;
  }
  return { tasks, needsHuman: lines.some((line) => HUMAN_STEP.test(line)) };
}

function readTasks(dir: string): string {
  try {
    return readFileSync(path.join(dir, "tasks.md"), "utf8");
  } catch {
    return "";
  }
}

function lastTouched(checkout: string, dir: string): { date: string; source: "git" | "mtime" } {
  const date = git(checkout, ["log", "-1", "--format=%cI", "--", path.relative(checkout, dir)])[0];
  if (date !== undefined) return { date, source: "git" };
  const mtimes = listDir(dir).map((name) => statSync(path.join(dir, name)).mtimeMs);
  return { date: new Date(Math.max(0, ...mtimes)).toISOString(), source: "mtime" };
}

/** OpenSpec changes dated in the window, deduplicated by name (archived copy, then main checkout, wins). */
export function openspecChanges(
  checkouts: readonly RepoCheckout[],
  labels: ReadonlyMap<string, string>,
  window: Window,
) {
  const candidates: ChangeRecord[] = [];
  for (const { dir: checkout, canonical } of checkouts) {
    const base = path.join(checkout, "openspec", "changes");
    const entries = [
      ...listDir(base)
        .filter((name) => name !== "archive")
        .map((name) => ({ dir: path.join(base, name), archived: false })),
      ...listDir(path.join(base, "archive")).map((name) => ({ dir: path.join(base, "archive", name), archived: true })),
    ];
    for (const entry of entries) {
      if (!isDir(entry.dir)) continue;
      const folder = path.basename(entry.dir);
      const prefix = /^(\d{4}-\d{2}-\d{2})-(.+)$/.exec(folder);
      const dated =
        entry.archived && prefix !== null
          ? { date: `${prefix[1]}T00:00:00Z`, source: "archive-prefix" as const }
          : lastTouched(checkout, entry.dir);
      if (!inWindow(window, dated.date)) continue;
      const summary = summarizeTasks(readTasks(entry.dir));
      candidates.push({
        repo: labels.get(canonical) ?? path.basename(canonical),
        canonical,
        checkout,
        name: prefix?.[2] ?? folder,
        archived: entry.archived,
        date: dated.date.slice(0, 10),
        dateSource: dated.source,
        ...summary,
      });
    }
  }
  const rank = (c: ChangeRecord) => (c.archived ? 0 : 2) + (c.checkout.includes(".lanes") ? 1 : 0);
  const byName = new Map<string, ChangeRecord>();
  for (const change of candidates.toSorted((a, b) => rank(a) - rank(b) || a.checkout.localeCompare(b.checkout))) {
    if (!byName.has(change.name)) byName.set(change.name, change);
  }
  return [...byName.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Worktrees other than the main checkout that exist right now (snapshot at run time). */
export function liveWorktrees(canonicals: readonly string[]): number {
  return canonicals.reduce(
    (sum, repo) =>
      sum +
      Math.max(0, git(repo, ["worktree", "list", "--porcelain"]).filter((l) => l.startsWith("worktree ")).length - 1),
    0,
  );
}
