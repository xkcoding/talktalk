// The agent's process tree: every descendant by parent pid, in any process group (Codex runs
// commands via `zsh -lc`, which may start new groups), plus members of those groups. Known limit:
// a process that double-forks and is re-parented to launchd leaves its group only if it calls
// setsid; such a process is not found.

export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
}

export interface ProcessTable {
  /** Every process visible to this user. */
  list(): readonly ProcessRow[];
  /** Sends `signal`; false when the process no longer exists. */
  kill(pid: number, signal: NodeJS.Signals | 0): boolean;
}

/** Descendants of `root` (not `root` itself), children before grandchildren. */
export function descendants(rows: readonly ProcessRow[], root: number): number[] {
  const children = new Map<number, number[]>();
  for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row.pid]);
  const found: number[] = [];
  const seen = new Set<number>([root]);
  const queue = [...(children.get(root) ?? [])];
  for (let pid = queue.shift(); pid !== undefined; pid = queue.shift()) {
    if (seen.has(pid)) continue;
    seen.add(pid);
    found.push(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  // Members of a descendant's process group that are not descendants themselves (re-parented).
  const groups = new Set(found.map((pid) => rows.find((row) => row.pid === pid)?.pgid));
  const rootGroup = rows.find((row) => row.pid === root)?.pgid;
  for (const row of rows) {
    if (seen.has(row.pid) || row.pgid === rootGroup || !groups.has(row.pgid)) continue;
    seen.add(row.pid);
    found.push(row.pid);
  }
  return found;
}

/** The system process table via `ps` (absolute path, explicit argv, no shell). */
export const systemProcessTable: ProcessTable = {
  list() {
    const result = Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,pgid="], {
      stdout: "pipe",
      stderr: "ignore",
      env: { PATH: "/usr/bin:/bin" },
    });
    const rows: ProcessRow[] = [];
    for (const line of result.stdout.toString().split("\n")) {
      const [pid, ppid, pgid] = line.trim().split(/\s+/).map(Number);
      if (pid !== undefined && ppid !== undefined && pgid !== undefined && pid > 0) rows.push({ pid, ppid, pgid });
    }
    return rows;
  },
  kill(pid, signal) {
    try {
      process.kill(pid, signal);
      return true;
    } catch {
      return false;
    }
  },
};
