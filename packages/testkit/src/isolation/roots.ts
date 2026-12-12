// Isolation roots under the tmp directory, and reaping of roots left behind by killed runs.
//
// A test process removes its root after its last run and on SIGINT/SIGTERM/SIGHUP (preload), but
// SIGKILL (agent tool timeouts, killed gates, lane command timeouts) skips both, so every new root first
// reaps stale siblings. Fail safe: a root is removed only when it provably belongs to a dead run.
// - Only marked roots (`owner.json`) are ever reaped: owned by this uid, a real directory, no
//   non-empty violations.log, unchanged for GRACE_MS, and the owner pid is gone or now belongs to
//   a process with another start time. Unmarked roots (older format) are never touched; see
//   docs/dev/README.md for the one-off manual cleanup.
// - A root is kept whole while any nested root below it (a child run whose TMPDIR pointed inside)
//   has violations, a live owner or no valid marker. This applies to exit cleanup too.
// - Deletion is race-safe: the candidate is renamed to a quarantine name in the same directory
//   (rename never follows a final symlink), its identity (dev/ino) and evidence are checked again,
//   then /bin/rm -rf (fts, physical walk: never follows symlinks) removes everything but the
//   marker, and the marker goes last, so an interrupted deletion stays reapable.
// - Work per run is bounded: entries listed, roots inspected and removed, entries scanned, the
//   ps call and the deletion time. Whatever is left waits for a later run.
import fs from "node:fs";
import path from "node:path";

import { field } from "./replace-module.ts";

const PREFIX = "talktalk-test-";
const MARKER = "owner.json";
const QUARANTINE = /\.reap-(\d+)$/;
const GRACE_MS = 60_000;
const MAX_LISTED = 4096;
const MAX_INSPECTED = 64;
const MAX_REMOVED = 4;
const SCAN_BUDGET = 50_000;
const DELETE_BUDGET_MS = 2_000;
const PS_TIMEOUT_MS = 2_000;

// Captured before the spawn guard wraps it; cleanup also runs after the guards are installed.
const spawnSync = Bun.spawnSync.bind(Bun);

interface Owner {
  readonly pid: number;
  /** `ps -o lstart=` of the owner (C locale, UTC); null when ps was unavailable. */
  readonly start: string | null;
}

interface ProcessInfo {
  readonly start: string;
  readonly args: string;
}

// `lstart` in the C locale: "Sat Dec 12 06:42:05 2026" (day of month space-padded).
const PS_LINE = /^\s*(\d+)\s+(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4})\s?(.*)$/;

/** Start time and command line by pid, from one bounded `ps` call; a missing pid is unknown. */
function processInfo(pids: readonly number[]): Map<number, ProcessInfo> {
  const info = new Map<number, ProcessInfo>();
  try {
    const result = spawnSync(["ps", "-ww", "-o", "pid=,lstart=,args=", "-p", pids.join(",")], {
      env: { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC0" },
      stdout: "pipe",
      stderr: "ignore",
      timeout: PS_TIMEOUT_MS,
    });
    for (const line of result.stdout.toString().split("\n")) {
      const [, pid, start, args] = PS_LINE.exec(line) ?? [];
      if (pid !== undefined && start !== undefined) info.set(Number(pid), { start, args: args ?? "" });
    }
  } catch {
    // No ps: identities stay unknown, so roots of live pids are kept.
  }
  return info;
}

/** How often bun test runs the global afterAll (`--rerun-each N`); undefined when unknown. */
function plannedRuns(self: ProcessInfo | undefined): number | undefined {
  if (self === undefined) return undefined;
  const runs = /\s--rerun-each(?:=|\s+)(\d+)/.exec(self.args)?.[1];
  return runs === undefined ? 1 : Math.max(1, Number(runs));
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return field(error, "code") !== "ESRCH"; // EPERM: the pid exists (another user's process).
  }
}

function readOwner(root: string, uid: number): Owner | undefined {
  try {
    const file = path.join(root, MARKER);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.uid !== uid || stat.size > 4096) return undefined;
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

const uid = (): number => process.getuid?.() ?? -1;

type Scan = "releasable" | "nested" | "too-large";

/**
 * Walks `root` without following symlinks, looking for nested roots that must be kept: with
 * violations, a live owner or no valid marker (it may be a run that is still starting).
 */
function scanNested(root: string, budget: { entries: number }): Scan {
  const pending = [root];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (--budget.entries < 0) return "too-large";
      if (!entry.isDirectory()) continue; // symlinks are not directories here: never followed
      const child = path.join(dir, entry.name);
      if (entry.name.startsWith(PREFIX)) {
        const owner = readOwner(child, uid());
        if (hasViolations(child) || owner === undefined || isAlive(owner.pid)) return "nested";
      }
      pending.push(child);
    }
  }
  return "releasable";
}

/** Exit cleanup of this run's own root: removed unless a nested root below it must be kept. */
export function removeOwnRoot(root: string): void {
  try {
    if (scanNested(root, { entries: Number.POSITIVE_INFINITY }) !== "releasable") return;
  } catch {
    return; // Unreadable part of the tree: keep it (fail safe).
  }
  fs.rmSync(root, { recursive: true, force: true });
}

/** Deletes a quarantined root, marker last; false when the time budget ran out first. */
function deleteTree(root: string, deadline: number): boolean {
  const entries = fs.readdirSync(root).filter((entry) => entry !== MARKER);
  if (entries.length > 0) {
    const timeout = deadline - Date.now();
    if (timeout <= 0) return false;
    const result = spawnSync(["/bin/rm", "-rf", "--", ...entries.map((entry) => path.join(root, entry))], {
      env: {},
      stdout: "ignore",
      stderr: "ignore",
      timeout,
    });
    if (result.exitCode !== 0) return false; // timed out or failed: the marker stays, a later run continues
  }
  fs.rmSync(path.join(root, MARKER), { force: true });
  fs.rmdirSync(root);
  return true;
}

export interface Candidate {
  readonly name: string;
  readonly root: string;
  readonly dev: number;
  readonly ino: number;
  readonly owner: Owner;
}

/** Up to MAX_INSPECTED root names from the first MAX_LISTED entries, sampled at random. */
function listNames(dir: string): string[] {
  const names: string[] = [];
  const handle = fs.opendirSync(dir);
  try {
    for (let listed = 0, entry = handle.readSync(); entry !== null && listed < MAX_LISTED; listed++) {
      if (entry.name.startsWith(PREFIX)) names.push(entry.name);
      entry = handle.readSync();
    }
  } finally {
    handle.closeSync();
  }
  // Random sample: concurrent runs spread over a backlog, and kept roots cannot starve the rest.
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [names[i], names[j]] = [names[j] ?? "", names[i] ?? ""];
  }
  return names.slice(0, MAX_INSPECTED);
}

/** A candidate whose owner is gone (`dead`) or alive and still to be compared by start time. */
function inspect(dir: string, name: string, now: number): { candidate: Candidate; dead: boolean } | undefined {
  const reaper = QUARANTINE.exec(name)?.[1];
  if (reaper !== undefined && isAlive(Number(reaper))) return undefined; // another run is deleting it
  const root = path.join(dir, name);
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== uid() || now - stat.mtimeMs < GRACE_MS || hasViolations(root)) {
    return undefined;
  }
  const owner = readOwner(root, uid());
  if (owner === undefined) return undefined; // unmarked: never reaped automatically
  const candidate = { name, root, dev: stat.dev, ino: stat.ino, owner };
  if (!isAlive(owner.pid)) return { candidate, dead: true };
  return owner.start === null ? undefined : { candidate, dead: false };
}

/** The path is still the directory that was inspected (not swapped, e.g. for a symlink). */
function isSameDir(file: string, candidate: Candidate): boolean {
  const stat = fs.lstatSync(file);
  return stat.isDirectory() && stat.uid === uid() && stat.dev === candidate.dev && stat.ino === candidate.ino;
}

/** Quarantines, re-checks and deletes one stale root; anything unexpected leaves it in place. */
function reap(dir: string, candidate: Candidate, budget: { entries: number }, deadline: number): void {
  if (!isSameDir(candidate.root, candidate)) return;
  const scan = scanNested(candidate.root, budget);
  if (scan === "too-large") {
    process.stderr.write(`talktalk testkit: kept stale test root ${candidate.root} (too large to check this run)\n`);
  }
  if (scan !== "releasable") return;
  const quarantine = path.join(dir, `${candidate.name.replace(QUARANTINE, "")}.reap-${process.pid}`);
  fs.renameSync(candidate.root, quarantine); // moves a swapped-in symlink itself, never its target
  if (
    !isSameDir(quarantine, candidate) ||
    hasViolations(quarantine) ||
    readOwner(quarantine, uid())?.pid !== candidate.owner.pid
  ) {
    fs.renameSync(quarantine, candidate.root); // put back whatever it is now
    return;
  }
  deleteTree(quarantine, deadline);
}

function reapQuietly(dir: string, candidate: Candidate, budget: { entries: number }, deadline: number): void {
  try {
    reap(dir, candidate, budget, deadline);
  } catch {
    // Another run got there first, or a file is busy: a later run retries.
  }
}

/** Test seam: `name` in `dir` as the reaper sees it, when its owner is gone. */
export function staleCandidate(dir: string, name: string): Candidate | undefined {
  const found = inspect(dir, name, Date.now());
  return found?.dead === true ? found.candidate : undefined;
}

/** Test seam: reaps one inspected candidate, best effort like a run's startup. */
export function reapCandidate(dir: string, candidate: Candidate): void {
  reapQuietly(dir, candidate, { entries: SCAN_BUDGET }, Date.now() + DELETE_BUDGET_MS);
}

export interface CreatedRoot {
  readonly root: string;
  /** How often the global afterAll runs in this process; undefined when unknown. */
  readonly runs: number | undefined;
}

/**
 * Reaps stale roots in `dir`, then creates a fresh root there with an ownership marker.
 * Reaping is best effort and never fails the run.
 */
export function createRoot(dir: string): CreatedRoot {
  const now = Date.now();
  const stale: Candidate[] = [];
  const live: Candidate[] = [];
  try {
    for (const name of listNames(dir)) {
      try {
        const found = inspect(dir, name, now);
        if (found !== undefined) (found.dead ? stale : live).push(found.candidate);
      } catch {
        // Vanished or unreadable (another run is reaping it): skip.
      }
    }
  } catch {
    // Unreadable tmp directory: nothing to reap.
  }
  const info = processInfo([process.pid, ...live.map((candidate) => candidate.owner.pid)]);
  for (const candidate of live) {
    const start = info.get(candidate.owner.pid)?.start;
    if (start !== undefined && start !== candidate.owner.start) stale.push(candidate); // pid reused
  }
  const budget = { entries: SCAN_BUDGET };
  const deadline = now + DELETE_BUDGET_MS;
  for (const candidate of stale.slice(0, MAX_REMOVED)) reapQuietly(dir, candidate, budget, deadline);

  const root = fs.mkdtempSync(path.join(dir, PREFIX));
  const self = info.get(process.pid);
  const owner: Owner = { pid: process.pid, start: self?.start ?? null };
  const pending = path.join(root, `${MARKER}.partial`);
  fs.writeFileSync(pending, JSON.stringify({ ...owner, createdAt: new Date(now).toISOString() }));
  fs.renameSync(pending, path.join(root, MARKER));
  return { root, runs: plannedRuns(self) };
}
