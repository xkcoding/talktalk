// Isolation roots under the tmp directory, and reaping of roots whose run has ended.
//
// A run never removes its own root (bun test emits no reliable "last moment": no process "exit",
// a global afterAll per file under --parallel, SIGKILL from tool timeouts). Instead every run, before
// creating its root, reaps stale sibling roots in the same tmp directory.
//
// Threat model: accidental deletion, not a same-uid adversary. A same-uid unsandboxed process can
// already delete anything this code could; agent lanes run sandboxed and cannot write the user tmp
// directory outside their lane tmp. So the reaper guards against accidents: the wrong directory,
// live roots, evidence (violations), symlinks inside a tree, and concurrent reapers. Residual: a
// deliberate same-uid swap of a quarantined path for a symlink in the instant between the final
// re-check and `rm` is not prevented.
//
// Rules:
// - Only marked roots (`owner.json`) are reaped: owned by this uid, a real directory, no non-empty
//   violations.log, unchanged for GRACE_MS, and the owner pid is gone or now belongs to a process
//   with another start time. Unmarked roots (older format) are never touched (docs/dev/README.md).
// - A root is kept whole while any nested root below it (a child run whose TMPDIR pointed inside)
//   has violations, a live owner or no valid marker.
// - Deletion: the root is renamed INTO a fresh private `talktalk-reap-XXXXXX` directory (the
//   destination cannot exist, so nothing is replaced), checked again (identity, violations, owner
//   pid and start, nested roots), then one `/bin/rm -rf -- <reap dir>` removes it (fts physical
//   walk: never follows symlinks). A failed re-check moves the root back when its name is free,
//   else into a fresh `talktalk-kept-XXXXXX` directory, which is never reaped. A
//   `talktalk-reap-*` directory older than REAP_LEFTOVER_MS (an interrupted delete) is removed
//   only when it is empty or marked validated.
// - Work per run is bounded by time and counts; whatever is left waits for a later run.
import fs from "node:fs";
import path from "node:path";

import { field } from "./replace-module.ts";

const PREFIX = "talktalk-test-";
const REAP_PREFIX = "talktalk-reap-";
const KEPT_PREFIX = "talktalk-kept-";
const MARKER = "owner.json";
const VALIDATED = "validated"; // in a reap dir: its root passed the re-check
const GRACE_MS = 60_000;
const REAP_LEFTOVER_MS = 60 * 60 * 1000;
const LIST_BUDGET_MS = 250;
const MAX_INSPECTED = 64;
const MAX_REMOVED = 16;
const SCAN_ENTRIES = 50_000;
const WORK_BUDGET_MS = 3_000;
const PS_TIMEOUT_MS = 2_000;

// Captured before the spawn guard wraps it.
const spawnSync = Bun.spawnSync.bind(Bun);

interface Owner {
  readonly pid: number;
  /** `ps -o lstart=` of the owner (C locale, UTC); null when ps was unavailable. */
  readonly start: string | null;
}

/** Start times by pid, from one bounded `ps` call; a missing pid is unknown. */
function processStarts(pids: readonly number[]): Map<number, string> {
  const starts = new Map<number, string>();
  try {
    const result = spawnSync(["ps", "-o", "pid=,lstart=", "-p", pids.join(",")], {
      env: { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC0" },
      stdout: "pipe",
      stderr: "ignore",
      timeout: PS_TIMEOUT_MS,
    });
    for (const line of result.stdout.toString().split("\n")) {
      const [, pid, start] = /^\s*(\d+)\s+(\S.*?)\s*$/.exec(line) ?? [];
      if (pid !== undefined && start !== undefined) starts.set(Number(pid), start);
    }
  } catch {
    // No ps: identities stay unknown, so roots of live pids are kept.
  }
  return starts;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return field(error, "code") !== "ESRCH"; // EPERM: the pid exists (another user's process).
  }
}

const uid = (): number => process.getuid?.() ?? -1;

function readOwner(root: string): Owner | undefined {
  try {
    const file = path.join(root, MARKER);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.uid !== uid() || stat.size > 4096) return undefined;
    const data: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    const pid = field(data, "pid");
    const start = field(data, "start");
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
    if (typeof start !== "string" && start !== null) return undefined;
    return { pid, start };
  } catch {
    return undefined;
  }
}

/** Non-empty or unreadable violations.log: keep the root for inspection. */
function hasViolations(root: string): boolean {
  try {
    const stat = fs.lstatSync(path.join(root, "violations.log"));
    return !stat.isFile() || stat.size > 0;
  } catch (error) {
    return field(error, "code") !== "ENOENT";
  }
}

const exists = (file: string): boolean => {
  try {
    fs.lstatSync(file);
    return true;
  } catch (error) {
    return field(error, "code") !== "ENOENT";
  }
};

interface Budget {
  entries: number;
  readonly deadline: number;
}

/** Calls `visit` for each entry of `dir` (read one at a time); false when `visit` stopped early. */
function eachEntry(dir: string, visit: (entry: fs.Dirent) => boolean): boolean {
  const handle = fs.opendirSync(dir);
  try {
    for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
      if (!visit(entry)) return false;
    }
    return true;
  } finally {
    handle.closeSync();
  }
}

/** A nested root that must be kept: violations, a live owner, or no valid marker (still starting). */
function mustKeepNested(child: string): boolean {
  const owner = readOwner(child);
  return owner === undefined || hasViolations(child) || isAlive(owner.pid);
}

/**
 * Walks `root` without following symlinks (a symlink is never a directory entry here). False when
 * a nested root must be kept or the budget ran out.
 */
function nestedReleasable(root: string, budget: Budget): boolean {
  const pending = [root];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    const parent = dir;
    const finished = eachEntry(parent, (entry) => {
      budget.entries -= 1;
      if (budget.entries < 0 || Date.now() > budget.deadline) return false;
      if (!entry.isDirectory()) return true;
      const child = path.join(parent, entry.name);
      if (entry.name.startsWith(PREFIX) && mustKeepNested(child)) return false;
      pending.push(child);
      return true;
    });
    if (!finished) return false;
  }
  return true;
}

export interface Candidate {
  readonly name: string;
  readonly root: string;
  readonly dev: number;
  readonly ino: number;
  readonly owner: Owner;
}

/** The path is still the directory that was inspected. */
function isSameDir(file: string, candidate: Candidate): boolean {
  const stat = fs.lstatSync(file);
  return stat.isDirectory() && stat.uid === uid() && stat.dev === candidate.dev && stat.ino === candidate.ino;
}

/** Root and leftover-reap names, a uniform sample over the whole directory (time-bounded). */
function listNames(dir: string, now: number): { roots: string[]; leftovers: string[] } {
  const roots: string[] = [];
  const leftovers: string[] = [];
  let seen = 0;
  eachEntry(dir, (entry) => {
    if (entry.name.startsWith(REAP_PREFIX)) leftovers.push(entry.name);
    else if (entry.name.startsWith(PREFIX)) {
      // Reservoir sampling: every matching name is equally likely, wherever it is listed.
      seen += 1;
      const slot = seen <= MAX_INSPECTED ? seen - 1 : Math.floor(Math.random() * seen);
      if (slot < MAX_INSPECTED) roots[slot] = entry.name;
    }
    return Date.now() - now < LIST_BUDGET_MS;
  });
  return { roots, leftovers };
}

/** A marked root whose owner is gone (`dead`) or alive and still to be compared by start time. */
function inspect(dir: string, name: string, now: number): { candidate: Candidate; dead: boolean } | undefined {
  const root = path.join(dir, name);
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== uid() || now - stat.mtimeMs < GRACE_MS || hasViolations(root)) {
    return undefined;
  }
  const owner = readOwner(root);
  if (owner === undefined) return undefined; // unmarked: never reaped automatically
  const candidate = { name, root, dev: stat.dev, ino: stat.ino, owner };
  if (!isAlive(owner.pid)) return { candidate, dead: true };
  return owner.start === null ? undefined : { candidate, dead: false };
}

function removeTree(file: string, deadline: number): void {
  const timeout = deadline - Date.now();
  if (timeout <= 0) return;
  spawnSync(["/bin/rm", "-rf", "--", file], { env: {}, stdout: "ignore", stderr: "ignore", timeout });
}

/** Moves a root that failed its re-check back to its name, or into a never-reaped kept dir. */
function restore(moved: string, candidate: Candidate, dir: string): void {
  if (!exists(candidate.root)) fs.renameSync(moved, candidate.root);
  else fs.renameSync(moved, path.join(fs.mkdtempSync(path.join(dir, KEPT_PREFIX)), candidate.name));
}

/** Quarantines, re-checks and deletes one stale root; anything unexpected keeps it. */
function reap(dir: string, candidate: Candidate, budget: Budget): void {
  if (!isSameDir(candidate.root, candidate) || !nestedReleasable(candidate.root, budget)) return;
  const quarantine = fs.mkdtempSync(path.join(dir, REAP_PREFIX));
  const moved = path.join(quarantine, candidate.name);
  fs.renameSync(candidate.root, moved); // fresh destination: replaces nothing; moves a symlink itself
  const owner = readOwner(moved);
  const intact =
    isSameDir(moved, candidate) &&
    !hasViolations(moved) &&
    owner?.pid === candidate.owner.pid &&
    owner.start === candidate.owner.start &&
    nestedReleasable(moved, budget);
  if (!intact) {
    restore(moved, candidate, dir);
    fs.rmdirSync(quarantine);
    return;
  }
  fs.writeFileSync(path.join(quarantine, VALIDATED), "");
  removeTree(quarantine, budget.deadline);
}

function quietly(action: () => void): void {
  try {
    action();
  } catch {
    // Vanished, busy or claimed by another run: a later run retries.
  }
}

/** Reaps stale roots and leftover reap dirs in `dir` within this run's budgets; never throws. */
function reapStaleRoots(dir: string): Map<number, string> {
  const now = Date.now();
  const budget: Budget = { entries: SCAN_ENTRIES, deadline: now + WORK_BUDGET_MS };
  let names = { roots: [] as string[], leftovers: [] as string[] };
  quietly(() => {
    names = listNames(dir, now);
  });
  for (const name of names.leftovers) {
    quietly(() => {
      const leftover = path.join(dir, name);
      const stat = fs.lstatSync(leftover);
      if (!stat.isDirectory() || stat.uid !== uid() || now - stat.mtimeMs <= REAP_LEFTOVER_MS) return;
      const entries = fs.readdirSync(leftover);
      if (entries.length === 0 || entries.includes(VALIDATED)) removeTree(leftover, budget.deadline);
    });
  }
  const stale: Candidate[] = [];
  const live: Candidate[] = [];
  for (const name of names.roots) {
    quietly(() => {
      const found = inspect(dir, name, now);
      if (found !== undefined) (found.dead ? stale : live).push(found.candidate);
    });
  }
  const known = processStarts([process.pid, ...live.map((candidate) => candidate.owner.pid)]);
  for (const candidate of live) {
    const start = known.get(candidate.owner.pid);
    if (start !== undefined && start !== candidate.owner.start) stale.push(candidate); // pid reused
  }
  for (const candidate of stale.slice(0, MAX_REMOVED)) quietly(() => reap(dir, candidate, budget));
  return known;
}

/** Test seam: `name` in `dir` as the reaper sees it, when its owner is gone. */
export function staleCandidate(dir: string, name: string): Candidate | undefined {
  const found = inspect(dir, name, Date.now());
  return found?.dead === true ? found.candidate : undefined;
}

/** Test seam: reaps one inspected candidate, best effort like a run's startup. */
export function reapCandidate(dir: string, candidate: Candidate): void {
  quietly(() => reap(dir, candidate, { entries: SCAN_ENTRIES, deadline: Date.now() + WORK_BUDGET_MS }));
}

/** Reaps stale roots in `dir`, then creates a fresh root there with an ownership marker. */
export function createRoot(dir: string): string {
  const starts = reapStaleRoots(dir); // includes this process's start time for the marker
  const root = fs.mkdtempSync(path.join(dir, PREFIX));
  const owner: Owner = { pid: process.pid, start: starts.get(process.pid) ?? null };
  const pending = path.join(root, `${MARKER}.partial`);
  fs.writeFileSync(pending, JSON.stringify({ ...owner, createdAt: new Date().toISOString() }));
  fs.renameSync(pending, path.join(root, MARKER));
  return root;
}
