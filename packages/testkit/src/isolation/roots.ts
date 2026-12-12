// Isolation roots under the tmp directory, and reaping of roots left behind by killed runs.
//
// A test process removes its root on exit and on SIGINT/SIGTERM/SIGHUP (preload), but SIGKILL
// (agent tool timeouts, killed gates, lane command timeouts) skips both, so every new root first
// reaps stale siblings. Fail safe: a root is removed only when it provably belongs to a dead run.
// - Marked root (`owner.json`): owned by this uid, a real directory (not a symlink), no
//   non-empty violations.log (kept for inspection, like a run with violations), unchanged for
//   GRACE_MS, and its owner pid is gone or now belongs to a process with another start time.
// - Unmarked root (written before markers existed): only when older than LEGACY_AGE_MS and its
//   entries are exactly bin/, home/, tmp/ (a clean old run). Anything else is never touched.
// Deleting never follows symlinks (fs.rmSync unlinks them) and the marker goes last, so a reaper
// killed halfway leaves a root the next run still recognises. Work per run is bounded.
import fs from "node:fs";
import path from "node:path";

import { field } from "./replace-module.ts";

const PREFIX = "talktalk-test-";
const MARKER = "owner.json";
const LEGACY_LAYOUT = "bin,home,tmp";
const GRACE_MS = 60_000;
const LEGACY_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_INSPECTED = 64;
const MAX_REMOVED = 4;

interface Owner {
  readonly pid: number;
  /** `ps -o lstart=` of the owner (C locale, UTC); null when ps was unavailable. */
  readonly start: string | null;
}

/** Start times by pid, from one `ps` call; a pid missing from the map is unknown. */
function processStarts(pids: readonly number[]): Map<number, string> {
  const starts = new Map<number, string>();
  try {
    const result = Bun.spawnSync(["ps", "-o", "pid=,lstart=", "-p", pids.join(",")], {
      env: { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC0" },
      stdout: "pipe",
      stderr: "ignore",
    });
    for (const line of result.stdout.toString().split("\n")) {
      const match = /^\s*(\d+)\s+(\S.*?)\s*$/.exec(line);
      if (match?.[1] !== undefined && match[2] !== undefined) starts.set(Number(match[1]), match[2]);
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

function isCleanLegacyRoot(root: string): boolean {
  const entries = fs.readdirSync(root).toSorted();
  return (
    entries.join(",") === LEGACY_LAYOUT && entries.every((entry) => fs.lstatSync(path.join(root, entry)).isDirectory())
  );
}

function removeRoot(root: string): void {
  for (const entry of fs.readdirSync(root)) {
    if (entry !== MARKER) fs.rmSync(path.join(root, entry), { recursive: true, force: true });
  }
  fs.rmSync(path.join(root, MARKER), { force: true });
  fs.rmdirSync(root);
}

interface Candidate {
  readonly root: string;
  readonly owner: Owner;
}

/** Stale roots in `dir`, plus roots of live pids whose start time the caller still has to compare. */
function staleRoots(dir: string, now: number, uid: number): { stale: string[]; live: Candidate[] } {
  const names = fs.readdirSync(dir).filter((name) => name.startsWith(PREFIX));
  const offset = Math.floor(Math.random() * names.length); // Concurrent runs spread over the backlog.
  const stale: string[] = [];
  const live: Candidate[] = [];
  for (const name of [...names.slice(offset), ...names.slice(0, offset)].slice(0, MAX_INSPECTED)) {
    try {
      const root = path.join(dir, name);
      const stat = fs.lstatSync(root);
      const age = now - stat.mtimeMs;
      if (!stat.isDirectory() || stat.uid !== uid || age < GRACE_MS || hasViolations(root)) continue;
      const owner = readOwner(root, uid);
      if (owner === undefined) {
        if (age >= LEGACY_AGE_MS && isCleanLegacyRoot(root)) stale.push(root);
      } else if (!isAlive(owner.pid)) {
        stale.push(root);
      } else if (owner.start !== null) {
        live.push({ root, owner });
      }
    } catch {
      // Vanished or unreadable (another run is reaping it): skip.
    }
  }
  return { stale, live };
}

/**
 * Reaps stale roots in `dir`, then creates a fresh root there with an ownership marker.
 * Reaping is best effort and never fails the run.
 */
export function createRoot(dir: string, now = Date.now()): string {
  const uid = process.getuid?.() ?? -1;
  let stale: string[] = [];
  let live: Candidate[] = [];
  try {
    ({ stale, live } = staleRoots(dir, now, uid));
  } catch {
    // Unreadable tmp directory: nothing to reap.
  }
  const starts = processStarts([process.pid, ...live.map((candidate) => candidate.owner.pid)]);
  for (const { root, owner } of live) {
    const start = starts.get(owner.pid);
    if (start !== undefined && start !== owner.start) stale.push(root); // pid reused by another process
  }
  for (const root of stale.slice(0, MAX_REMOVED)) {
    try {
      removeRoot(root);
    } catch {
      // Another run removed it first, or a file is busy: the next run retries.
    }
  }

  const root = fs.mkdtempSync(path.join(dir, PREFIX));
  const owner: Owner = { pid: process.pid, start: starts.get(process.pid) ?? null };
  const pending = path.join(root, `${MARKER}.partial`);
  fs.writeFileSync(pending, JSON.stringify({ ...owner, createdAt: new Date(now).toISOString() }));
  fs.renameSync(pending, path.join(root, MARKER));
  return root;
}
