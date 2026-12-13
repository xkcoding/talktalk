// Isolation roots under the tmp directory, and reaping of roots whose run has ended.
//
// A run never removes its own root (bun test emits no reliable "last moment": no process "exit",
// a global afterAll per file under --parallel, SIGKILL from tool timeouts). Instead every run, before
// creating its root, selects stale sibling roots in the same tmp directory and hands them to one
// detached worker (reap-tree.ts) that validates, claims and deletes them after the run has gone on.
//
// Threat model: accidental deletion, not a same-uid adversary. A same-uid unsandboxed process can
// already delete anything this code could; agent lanes run sandboxed and cannot write the user tmp
// directory outside their lane tmp. So the reaper guards against accidents: the wrong directory,
// live roots, evidence (violations), symlinks inside a tree, and concurrent reapers. Names are
// compared case-insensitively (APFS). Residual risks, accepted under this model:
// - a same-uid swap of a directory inside a claimed tree for a symlink mid-walk is not prevented;
//   the window is now the whole detached delete (minutes for a large root), not an instant;
// - an append to a violations.log between its check and its unlink is lost; only a writer that
//   outlived its dead owner can do that;
// - a worker suspended (SIGSTOP, hung file system) for more than REAP_LEFTOVER_MS stops refreshing
//   its reap directory, so a later run may resume the same tree; both then delete only what passed
//   validation, so the result is the same.
// The worker exits 1 when a delete stopped part-way; `createRoot().reaped` reports that, or a
// failed launch, instead of swallowing it.
//
// Rules:
// - Only marked roots (`owner.json`) are reaped: owned by this uid, a real directory, no non-empty
//   violations.log, unchanged for GRACE_MS, and the owner pid is gone or now belongs to a process
//   with another start time. Unmarked roots (older format) are never touched (docs/dev/README.md).
// - A root is kept whole while anything below it has a non-empty violations.log, or a nested root
//   (a child run whose TMPDIR pointed inside) has a live owner or no valid marker. The worker walks
//   the whole tree for this, with no entry limit, before it moves anything.
// - Claim and delete (worker): the root is renamed INTO a fresh private `talktalk-reap-XXXXXX`
//   directory (the destination cannot exist, so nothing is replaced; a reaper that loses the race
//   removes its own empty reap dir), checked again (identity, owner pid and start, the whole tree),
//   then deleted depth first without following symlinks: in each directory the violations.log is
//   checked right before it goes and `owner.json` goes last, so an interrupted delete leaves every
//   remaining root marked and resumable. A failed re-check moves the root back when its name is
//   free, else into a fresh `talktalk-kept-XXXXXX` directory, which is never reaped. The worker
//   runs in its own session with stdio ignored, so it outlives the run that started it, and touches
//   its reap directory at least every 1000 entries, so an active delete never looks abandoned.
// - Leftover reap directories (named exactly as mkdtemp names them, owned by us, real directories,
//   unchanged for REAP_LEFTOVER_MS) are rmdir'ed when empty or holding only an empty directory (the
//   last step of an interrupted delete). One holding exactly one root that passes the rules above is
//   resumed like a fresh root. Anything else keeps it for manual cleanup.
// - Work per run at startup is bounded: one deadline and one removal count shared by leftovers and
//   roots, uniform samples of roots and leftovers processed in random order, and `ps` limited to
//   the time left. Listing reads the whole tmp directory (names only, one readdir): its cost grows
//   with the number of entries there. Validation and deletion run in the worker, outside the budget.
import fs from "node:fs";
import path from "node:path";

import { type Candidate, hasViolations, isAlive, type Owner, PREFIX, quietly, readOwner, uid } from "./reap-tree.ts";

const REAP_NAME = /^talktalk-reap-[A-Za-z0-9]{6}$/; // exactly what mkdtempSync creates
const MARKER = "owner.json";
const GRACE_MS = 60_000;
const REAP_LEFTOVER_MS = 60 * 60 * 1000;
const MAX_INSPECTED = 64;
const MAX_REMOVED = 16;
const WORK_BUDGET_MS = 3_000;
const PS_TIMEOUT_MS = 2_000;
const WORKER = path.join(import.meta.dir, "reap-tree.ts");

// Captured before the spawn guard wraps them.
const spawnSync = Bun.spawnSync.bind(Bun);
const spawn = Bun.spawn.bind(Bun);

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

/** Uniform random samples of root names and leftover reap directories, in random order. */
function listNames(dir: string): { roots: string[]; leftovers: string[] } {
  const names = fs.readdirSync(dir);
  return {
    roots: shuffled(names.filter((name) => name.startsWith(PREFIX))).slice(0, MAX_INSPECTED),
    leftovers: shuffled(names.filter((name) => REAP_NAME.test(name))).slice(0, MAX_INSPECTED),
  };
}

/** A marked root in `dir` whose owner is gone (`dead`) or alive and still to be compared by start time. */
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

/**
 * A leftover reap directory unchanged for REAP_LEFTOVER_MS: removed when empty or holding only an
 * empty directory, inspected when it holds exactly one root. Never recursive.
 */
function checkLeftover(dir: string, name: string, now: number, work: Work): ReturnType<typeof inspect> {
  const leftover = path.join(dir, name);
  const stat = fs.lstatSync(leftover);
  if (!stat.isDirectory() || stat.uid !== uid() || now - stat.mtimeMs <= REAP_LEFTOVER_MS) return undefined;
  const entries = fs.readdirSync(leftover);
  const [only] = entries;
  if (entries.length > 1 || (only !== undefined && !only.startsWith(PREFIX))) return undefined;
  const found = only === undefined ? undefined : inspect(leftover, only, now);
  if (found !== undefined) return found;
  if (only !== undefined) fs.rmdirSync(path.join(leftover, only)); // throws unless it is an empty directory
  fs.rmdirSync(leftover);
  work.removals += 1;
  return undefined;
}

/** What became of a run's reap worker: none needed, failed to launch, or exited (1: a delete stopped part-way). */
export type Reaped =
  | { readonly worker: "none" }
  | { readonly worker: "failed"; readonly error: string }
  | { readonly worker: "exited"; readonly exitCode: number };

/** Starts the detached worker on `candidates`; resolves with its outcome, never rejects. */
function startWorker(dir: string, candidates: readonly Candidate[]): Promise<Reaped> {
  try {
    const worker = spawn([process.execPath, WORKER, JSON.stringify({ dir, candidates })], {
      cwd: "/", // no bunfig.toml: the worker runs without the test preload
      env: { PATH: "/bin:/usr/bin" },
      stdio: ["ignore", "ignore", "ignore"],
      detached: true, // own session: outlives this run and signals sent to its process group
    });
    worker.unref();
    return worker.exited.then((exitCode) => ({ worker: "exited", exitCode }));
  } catch (error) {
    return Promise.resolve({ worker: "failed", error: String(error) });
  }
}

/** Selects stale roots and leftover reap dirs in `dir` within this run's budget; never throws. */
function reapStaleRoots(dir: string): { starts: Map<number, string>; done: Promise<Reaped> } {
  const now = Date.now();
  const work: Work = { deadline: now + WORK_BUDGET_MS, removals: 0 };
  let names = { roots: [] as string[], leftovers: [] as string[] };
  quietly(() => {
    names = listNames(dir);
  });
  const stale: Candidate[] = [];
  const live: Candidate[] = [];
  const sort = (found: ReturnType<typeof inspect>): void => {
    if (found !== undefined) (found.dead ? stale : live).push(found.candidate);
  };
  for (const name of names.leftovers) {
    if (!canRemove(work)) break;
    quietly(() => sort(checkLeftover(dir, name, now, work)));
  }
  for (const name of names.roots) {
    if (timeLeft(work) <= 0) break;
    quietly(() => sort(inspect(dir, name, now)));
  }
  const pids = [process.pid, ...live.map((candidate) => candidate.owner.pid)];
  const starts = processStarts(pids, Math.min(timeLeft(work), PS_TIMEOUT_MS));
  for (const candidate of live) {
    const start = starts.get(candidate.owner.pid);
    if (start !== undefined && start !== candidate.owner.start) stale.push(candidate); // pid reused
  }
  const chosen = shuffled(stale).slice(0, Math.max(0, MAX_REMOVED - work.removals));
  const done: Promise<Reaped> =
    chosen.length > 0 && timeLeft(work) > 0 ? startWorker(dir, chosen) : Promise.resolve({ worker: "none" });
  return { starts, done };
}

/** Test seam: `name` in `dir` as the reaper sees it, when its owner is gone. */
export function staleCandidate(dir: string, name: string): Candidate | undefined {
  const found = inspect(dir, name, Date.now());
  return found?.dead === true ? found.candidate : undefined;
}

/** Test seam: reaps one inspected candidate in a worker; resolves with its outcome. */
export function reapCandidate(dir: string, candidate: Candidate): Promise<Reaped> {
  return startWorker(dir, [candidate]);
}

/**
 * Reaps stale roots in `dir`, then creates a fresh root there with an ownership marker. `reaped`
 * resolves with the outcome of the detached worker started for this reap (tests wait on it).
 */
export function createRoot(dir: string): { root: string; reaped: Promise<Reaped> } {
  const { starts, done } = reapStaleRoots(dir); // includes this process's start time for the marker
  const root = fs.mkdtempSync(path.join(dir, PREFIX));
  const owner: Owner = { pid: process.pid, start: starts.get(process.pid) ?? null };
  const pending = path.join(root, `${MARKER}.partial`);
  fs.writeFileSync(pending, JSON.stringify({ ...owner, createdAt: new Date().toISOString() }));
  fs.renameSync(pending, path.join(root, MARKER));
  return { root, reaped: done };
}
