// Tree work of reaping: the checks shared with the startup selection (roots.ts), and the detached
// worker this file is when run directly (`bun reap-tree.ts <job JSON>`), which validates, claims,
// re-checks and deletes the candidates the startup selected. See roots.ts for the rules.
import fs from "node:fs";
import path from "node:path";

import { field } from "./replace-module.ts";

export const PREFIX = "talktalk-test-";
const REAP_PREFIX = "talktalk-reap-";
const KEPT_PREFIX = "talktalk-kept-";
const MARKER = "owner.json";
const LOG = "violations.log";
/** A running worker refreshes its reap directory's mtime at least this often (in entries). */
const BEAT_ENTRIES = 1000;

export interface Owner {
  readonly pid: number;
  /** `ps -o lstart=` of the owner (C locale, UTC); null when ps was unavailable. */
  readonly start: string | null;
}

export interface Candidate {
  readonly name: string;
  /** Where the root is now: in the tmp directory, or in a leftover reap directory there. */
  readonly root: string;
  readonly dev: number;
  readonly ino: number;
  readonly owner: Owner;
}

export const uid = (): number => process.getuid?.() ?? -1;

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return field(error, "code") !== "ESRCH"; // EPERM: the pid exists (another user's process).
  }
}

export function readOwner(root: string): Owner | undefined {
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
export function hasViolations(root: string): boolean {
  try {
    const stat = fs.lstatSync(path.join(root, LOG));
    return !stat.isFile() || stat.size > 0;
  } catch (error) {
    return field(error, "code") !== "ENOENT";
  }
}

// Names compare case-insensitively: on a case-insensitive APFS volume `Violations.log` and
// `TalkTalk-Test-x` are what a run wrote as `violations.log` and `talktalk-test-x`.
const isLog = (name: string): boolean => name.toLowerCase() === LOG;
const isRootName = (name: string): boolean => name.toLowerCase().startsWith(PREFIX);

/** A non-empty or non-regular violations log is evidence. */
function violated(file: string): boolean {
  const stat = fs.lstatSync(file);
  return !stat.isFile() || stat.size > 0;
}

export function quietly(action: () => void): void {
  try {
    action();
  } catch {
    // Vanished, busy or claimed by another reaper: a later run retries.
  }
}

/**
 * A nested root that must be kept: violations, a live owner, or no marker (still starting). In a
 * reap directory no run can start, so an empty unmarked one is only what an interrupted delete left.
 */
function mustKeepNested(child: string, quarantined: boolean): boolean {
  const owner = readOwner(child);
  if (owner === undefined) return !quarantined || fs.readdirSync(child).length > 0;
  return hasViolations(child) || isAlive(owner.pid);
}

/** Walks the whole tree, never following symlinks: false on a non-empty violations.log or a kept nested root. */
function releasable(root: string, quarantined: boolean, beat: () => void): boolean {
  const pending = [root];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      beat();
      const child = path.join(dir, entry.name);
      if (isLog(entry.name) && violated(child)) return false;
      if (!entry.isDirectory()) continue;
      if (isRootName(entry.name) && mustKeepNested(child, quarantined)) return false;
      pending.push(child);
    }
  }
  return true;
}

/**
 * Deletes `dir` depth first, never following symlinks. In each directory its violations logs are
 * checked right before they go and its marker (a regular file) goes last; if the directory cannot
 * be removed then (an entry was added meanwhile) the marker is written back. So whatever an
 * interruption or a failure leaves stays marked. Throws on anything unexpected, keeping the rest.
 */
export function deleteTree(dir: string, beat: () => void = () => {}): void {
  const logs: string[] = [];
  const markers: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (isLog(entry.name)) logs.push(file);
    else if (entry.isFile() && entry.name.toLowerCase() === MARKER) markers.push(file);
    else if (!entry.isDirectory()) fs.unlinkSync(file);
    else if (isRootName(entry.name) && mustKeepNested(file, true)) throw new Error(`kept: ${file}`);
    else deleteTree(file, beat);
    beat();
  }
  for (const log of logs) {
    if (violated(log)) throw new Error(`violations: ${log}`);
    fs.unlinkSync(log);
  }
  const saved = markers.map((marker) => ({ marker, data: fs.readFileSync(marker) }));
  for (const { marker } of saved) fs.unlinkSync(marker);
  try {
    fs.rmdirSync(dir);
  } catch (error) {
    for (const { marker, data } of saved) fs.writeFileSync(marker, data, { flag: "wx" }); // stay resumable
    throw error;
  }
}

/** The path is still the inspected directory with the same owner, and the whole tree is releasable. */
function intact(root: string, candidate: Candidate, quarantined: boolean, beat: () => void): boolean {
  try {
    const stat = fs.lstatSync(root);
    const owner = readOwner(root);
    return (
      stat.isDirectory() &&
      stat.uid === uid() &&
      stat.dev === candidate.dev &&
      stat.ino === candidate.ino &&
      owner?.pid === candidate.owner.pid &&
      owner.start === candidate.owner.start &&
      !hasViolations(root) &&
      releasable(root, quarantined, beat)
    );
  } catch {
    return false; // the tree changed under the walk
  }
}

/** Moves a root that failed its re-check back to its name, or into a never-reaped kept dir. */
function restore(moved: string, candidate: Candidate, dir: string): void {
  try {
    fs.lstatSync(candidate.root);
  } catch {
    try {
      fs.renameSync(moved, candidate.root);
      return;
    } catch {
      // its parent (a resumed leftover) is gone
    }
  }
  fs.renameSync(moved, path.join(fs.mkdtempSync(path.join(dir, KEPT_PREFIX)), candidate.name));
}

/** Validates, claims (rename into a fresh reap dir), re-checks and deletes one root. */
function reapOne(dir: string, candidate: Candidate): void {
  const from = path.dirname(candidate.root);
  const quarantined = from !== dir; // a leftover reap directory being resumed
  if (!intact(candidate.root, candidate, quarantined, () => {})) return;
  const quarantine = fs.mkdtempSync(path.join(dir, REAP_PREFIX));
  const moved = path.join(quarantine, candidate.name);
  try {
    fs.renameSync(candidate.root, moved); // fresh destination: replaces nothing; moves a symlink itself
  } catch {
    fs.rmdirSync(quarantine); // another reaper claimed it first
    return;
  }
  if (quarantined) quietly(() => fs.rmdirSync(from));
  let entries = 0;
  const beat = (): void => {
    entries += 1;
    if (entries % BEAT_ENTRIES === 0) fs.utimesSync(quarantine, new Date(), new Date());
  };
  if (!intact(moved, candidate, true, beat)) {
    restore(moved, candidate, dir);
    fs.rmdirSync(quarantine);
    return;
  }
  deleteTree(moved, beat);
  fs.rmdirSync(quarantine);
}

/** A candidate as roots.ts wrote it into the job; anything else is skipped. */
function parseCandidate(value: unknown): Candidate | undefined {
  const [name, root, dev, ino, owner] = ["name", "root", "dev", "ino", "owner"].map((key) => field(value, key));
  const [pid, start] = [field(owner, "pid"), field(owner, "start")];
  if (typeof name !== "string" || typeof root !== "string" || typeof dev !== "number" || typeof ino !== "number") {
    return undefined;
  }
  if (typeof pid !== "number" || (typeof start !== "string" && start !== null)) return undefined;
  return { name, root, dev, ino, owner: { pid, start } };
}

if (import.meta.main) {
  const job: unknown = JSON.parse(process.argv[2] ?? "null");
  const dir = field(job, "dir");
  const candidates: unknown = field(job, "candidates");
  if (typeof dir !== "string" || !Array.isArray(candidates)) throw new Error("talktalk reap worker: bad job");
  let failed = 0;
  for (const value of candidates) {
    const candidate = parseCandidate(value);
    try {
      if (candidate === undefined) throw new Error("bad candidate");
      reapOne(dir, candidate);
    } catch {
      failed += 1; // a delete that stopped part-way: kept, resumable, reported by the exit status
    }
  }
  process.exitCode = failed === 0 ? 0 : 1;
}
