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
//   pid and start, nested roots), then `/bin/rm -rf -- <reap dir>/<root>` removes it (fts physical
//   walk: never follows symlinks) and the then empty reap directory is removed with rmdir. A failed
//   re-check moves the root back when its name is free, else into a fresh `talktalk-kept-XXXXXX`
//   directory, which is never reaped.
// - Leftover reap directories are only ever rmdir'ed: empty, named exactly as mkdtemp names them,
//   older than REAP_LEFTOVER_MS. A non-empty one (an interrupted delete) is left for manual cleanup.
// - Work per run is bounded: one deadline and one removal count shared by leftovers and roots, a
//   uniform sample of roots processed in random order, an entry limit per scan, and `ps` limited
//   to the time left. Listing reads the whole tmp directory (names only, one readdir): its cost
//   grows with the number of entries there. Whatever is left waits for a later run.
import fs from "node:fs";
import path from "node:path";

import { field } from "./replace-module.ts";

const PREFIX = "talktalk-test-";
const REAP_PREFIX = "talktalk-reap-";
const REAP_NAME = /^talktalk-reap-[A-Za-z0-9]{6}$/; // exactly what mkdtempSync creates
const KEPT_PREFIX = "talktalk-kept-";
const MARKER = "owner.json";
const GRACE_MS = 60_000;
const REAP_LEFTOVER_MS = 60 * 60 * 1000;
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

/** Start times by pid, from one `ps` call limited to `timeout`; a missing pid is unknown. */
function processStarts(pids: readonly number[], timeout: number): Map<number, string> {
  const starts = new Map<number, string>();
  if (timeout <= 0) return starts;
  try {
    const result = spawnSync(["ps", "-o", "pid=,lstart=", "-p", pids.join(",")], {
      env: { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC0" },
      stdout: "pipe",
      stderr: "ignore",
      timeout,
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

/** This run's shared reaping budget. */
interface Work {
  readonly deadline: number;
  removals: number;
}

const timeLeft = (work: Work): number => work.deadline - Date.now();
const canRemove = (work: Work): boolean => work.removals < MAX_REMOVED && timeLeft(work) > 0;

function shuffled<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const [a, b] = [copy[i], copy[j]];
    if (a !== undefined && b !== undefined) [copy[i], copy[j]] = [b, a];
  }
  return copy;
}

/** A nested root that must be kept: violations, a live owner, or no valid marker (still starting). */
function mustKeepNested(child: string): boolean {
  const owner = readOwner(child);
  return owner === undefined || hasViolations(child) || isAlive(owner.pid);
}

/**
 * Walks `root` without following symlinks (a symlink is never a directory entry here), within its
 * own SCAN_ENTRIES limit. False when a nested root must be kept, or the limit or time ran out.
 */
function nestedReleasable(root: string, work: Work): boolean {
  let entries = SCAN_ENTRIES;
  const pending = [root];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    const list = fs.readdirSync(dir, { withFileTypes: true });
    entries -= list.length;
    if (entries < 0 || timeLeft(work) <= 0) return false;
    for (const entry of list) {
      if (!entry.isDirectory()) continue;
      const child = path.join(dir, entry.name);
      if (entry.name.startsWith(PREFIX) && mustKeepNested(child)) return false;
      pending.push(child);
    }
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

/** A uniform random sample of root names, and the leftover reap directories, in random order. */
function listNames(dir: string): { roots: string[]; leftovers: string[] } {
  const names = fs.readdirSync(dir);
  return {
    roots: shuffled(names.filter((name) => name.startsWith(PREFIX))).slice(0, MAX_INSPECTED),
    leftovers: shuffled(names.filter((name) => REAP_NAME.test(name))),
  };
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

/** Moves a root that failed its re-check back to its name, or into a never-reaped kept dir. */
function restore(moved: string, candidate: Candidate, dir: string): void {
  if (!exists(candidate.root)) fs.renameSync(moved, candidate.root);
  else fs.renameSync(moved, path.join(fs.mkdtempSync(path.join(dir, KEPT_PREFIX)), candidate.name));
}

/** Quarantines, re-checks and deletes one stale root; anything unexpected keeps it. True when rm ran. */
function reap(dir: string, candidate: Candidate, work: Work): boolean {
  if (!isSameDir(candidate.root, candidate) || !nestedReleasable(candidate.root, work)) return false;
  const quarantine = fs.mkdtempSync(path.join(dir, REAP_PREFIX));
  const moved = path.join(quarantine, candidate.name);
  fs.renameSync(candidate.root, moved); // fresh destination: replaces nothing; moves a symlink itself
  const owner = readOwner(moved);
  const intact =
    isSameDir(moved, candidate) &&
    !hasViolations(moved) &&
    owner?.pid === candidate.owner.pid &&
    owner.start === candidate.owner.start &&
    nestedReleasable(moved, work);
  if (!intact || timeLeft(work) <= 0) {
    restore(moved, candidate, dir);
    fs.rmdirSync(quarantine);
    return false;
  }
  const rm = ["/bin/rm", "-rf", "--", moved];
  spawnSync(rm, { env: {}, stdout: "ignore", stderr: "ignore", timeout: timeLeft(work) });
  quietly(() => fs.rmdirSync(quarantine)); // fails if rm was interrupted: left for manual cleanup
  return true;
}

/** An empty leftover reap directory (from a run killed between mkdtemp and rename) is removed. */
function removeLeftover(dir: string, name: string, now: number): boolean {
  const leftover = path.join(dir, name);
  const stat = fs.lstatSync(leftover);
  if (!stat.isDirectory() || stat.uid !== uid() || now - stat.mtimeMs <= REAP_LEFTOVER_MS) return false;
  fs.rmdirSync(leftover); // never recursive: a non-empty leftover throws and stays
  return true;
}

function quietly(action: () => void): void {
  try {
    action();
  } catch {
    // Vanished, busy or claimed by another run: a later run retries.
  }
}

/** Reaps stale roots and leftover reap dirs in `dir` within this run's budget; never throws. */
function reapStaleRoots(dir: string): Map<number, string> {
  const now = Date.now();
  const work: Work = { deadline: now + WORK_BUDGET_MS, removals: 0 };
  let names = { roots: [] as string[], leftovers: [] as string[] };
  quietly(() => {
    names = listNames(dir);
  });
  for (const name of names.leftovers) {
    if (!canRemove(work)) break;
    quietly(() => {
      if (removeLeftover(dir, name, now)) work.removals += 1;
    });
  }
  const stale: Candidate[] = [];
  const live: Candidate[] = [];
  for (const name of names.roots) {
    if (timeLeft(work) <= 0) break;
    quietly(() => {
      const found = inspect(dir, name, now);
      if (found !== undefined) (found.dead ? stale : live).push(found.candidate);
    });
  }
  const pids = [process.pid, ...live.map((candidate) => candidate.owner.pid)];
  const known = processStarts(pids, Math.min(timeLeft(work), PS_TIMEOUT_MS));
  for (const candidate of live) {
    const start = known.get(candidate.owner.pid);
    if (start !== undefined && start !== candidate.owner.start) stale.push(candidate); // pid reused
  }
  for (const candidate of shuffled(stale)) {
    if (!canRemove(work)) break;
    quietly(() => {
      if (reap(dir, candidate, work)) work.removals += 1;
    });
  }
  return known;
}

/** Test seam: `name` in `dir` as the reaper sees it, when its owner is gone. */
export function staleCandidate(dir: string, name: string): Candidate | undefined {
  const found = inspect(dir, name, Date.now());
  return found?.dead === true ? found.candidate : undefined;
}

/** Test seam: reaps one inspected candidate, best effort like a run's startup. */
export function reapCandidate(dir: string, candidate: Candidate): void {
  quietly(() => reap(dir, candidate, { deadline: Date.now() + WORK_BUDGET_MS, removals: 0 }));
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
