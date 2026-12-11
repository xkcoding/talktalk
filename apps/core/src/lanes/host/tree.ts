// The process table as the lane host sees it: live processes (zombies excluded) with parent pid,
// process group and start time. `descendants` follows parent pids from a root; lane membership
// beyond the live tree (re-parented processes) is tracked by host/members.ts.

export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  /** `ps -o lstart=` (C locale): with the pid, identifies a process across pid reuse. */
  readonly start: string;
}

export interface ProcessTable {
  /** Every live (non-zombie) process visible to this user. */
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
  return found;
}

const ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/;

/** The system process table via `ps` (absolute path, explicit argv, no shell). */
export const systemProcessTable: ProcessTable = {
  list() {
    const result = Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,pgid=,stat=,lstart="], {
      stdout: "pipe",
      stderr: "ignore",
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
    });
    const rows: ProcessRow[] = [];
    for (const line of result.stdout.toString().split("\n")) {
      const match = ROW.exec(line);
      if (match === null) continue;
      const [, pid = "", ppid = "", pgid = "", stat = "", start = ""] = match;
      if (stat.startsWith("Z") || Number(pid) <= 0) continue;
      rows.push({ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), start });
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
