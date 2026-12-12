// Lane process membership (design D9 "Lane membership"): every process the lane ever ran that the
// lane host has seen, kept by (pid, start time) so pid reuse never makes an unrelated process a
// member, and persisted next to the journal so `stopAllLaneHosts` can reap without the lane host.
//
// A sweep re-reads the process table and adds, until nothing changes, every live process whose
// parent is a live member or whose process group leader is a live member — always the recorded
// incarnation (pid and start time). A group whose leader is gone is never trusted: its id may
// since name an unrelated group (pid reuse), so its members join only if seen individually.
// macOS offers no unprivileged marker that survives a double fork plus `setsid` and names the lane
// (measured, design D9), so a process whose whole chain of intermediates lived and died between
// two sweeps is not seen: that is the residual risk design D9 documents.
import fs from "node:fs";
import path from "node:path";

import type { ProcessRow, ProcessTable } from "./tree.ts";

/** How often the lane host sweeps while lane processes exist. */
export const SWEEP_MS = 100;

type Known = ReadonlyMap<number, string>;

function decode(text: string): Map<number, string> {
  const known = new Map<number, string>();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return known;
  }
  if (!Array.isArray(value)) return known;
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const pid: unknown = Reflect.get(entry, "pid");
    const start: unknown = Reflect.get(entry, "start");
    if (Number.isSafeInteger(pid) && Number(pid) > 1 && typeof start === "string") known.set(Number(pid), start);
  }
  return known;
}

/** The members alive in `rows`, after adding every newly linked process to `known`. */
function closure(rows: readonly ProcessRow[], known: Map<number, string>, never: ReadonlySet<number>): number[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const isLive = (pid: number) => known.has(pid) && byPid.get(pid)?.start === known.get(pid);
  const live = new Set([...known.keys()].filter(isLive));
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows) {
      if (live.has(row.pid) || never.has(row.pid) || row.pid <= 1) continue;
      // The group leader must be a live recorded incarnation (`live` holds only those).
      if (!live.has(row.ppid) && !live.has(row.pgid)) continue;
      known.set(row.pid, row.start);
      live.add(row.pid);
      grew = true;
    }
  }
  return [...live];
}

export class LaneMembers {
  readonly #table: ProcessTable;
  readonly #file: string | undefined;
  readonly #readOnly: boolean;
  readonly #known: Map<number, string>;
  /** Never members: the lane host itself (an in-process test host shares its process group). */
  readonly #never: ReadonlySet<number>;

  constructor(
    table: ProcessTable,
    options: {
      readonly file?: string;
      readonly never?: readonly number[];
      /**
       * Reads `file` but never writes it. The lane host is the file's only writer; uninstall keeps
       * what it discovers in memory, so it can never overwrite a newer recording with a stale set.
       */
      readonly readOnly?: boolean;
    } = {},
  ) {
    this.#table = table;
    this.#file = options.file;
    this.#readOnly = options.readOnly === true;
    this.#never = new Set([process.pid, ...(options.never ?? [])]);
    let text = "";
    try {
      text = options.file === undefined ? "" : fs.readFileSync(options.file, "utf8");
    } catch {
      text = "";
    }
    this.#known = decode(text);
  }

  get known(): Known {
    return this.#known;
  }

  /**
   * Merges incarnations recorded elsewhere (a fresh read of `members.json`); a pid recorded with
   * another start time is the newer incarnation. True when anything was added or replaced.
   */
  adopt(known: Known): boolean {
    let changed = false;
    for (const [pid, start] of known) {
      if (this.#never.has(pid) || this.#known.get(pid) === start) continue;
      this.#known.set(pid, start);
      changed = true;
    }
    if (changed) this.#persist();
    return changed;
  }

  /** Records a root of the lane (the agent process, or the lane host for uninstall). */
  add(pid: number): void {
    const row = this.#table.list().find((entry) => entry.pid === pid);
    if (row === undefined || this.#never.has(pid)) return;
    this.#known.set(pid, row.start);
    this.#persist();
  }

  /** Of `pids`, those that are still the recorded incarnation in a fresh read of the table. */
  confirm(pids: readonly number[]): Set<number> {
    const rows = new Map(this.#table.list().map((row) => [row.pid, row.start]));
    return new Set(pids.filter((pid) => this.#known.has(pid) && rows.get(pid) === this.#known.get(pid)));
  }

  /** Re-reads the process table, records every newly linked process; the live members. */
  sweep(): number[] {
    const before = this.#known.size;
    const live = closure(this.#table.list(), this.#known, this.#never);
    if (this.#known.size !== before) this.#persist();
    return live;
  }

  /**
   * The last failure to write `members.json`, if the latest write failed. Persistence serves only
   * uninstall without the lane host; a failure never stops a sweep or a kill (the in-memory set
   * stays complete) and is reported by the caller (`members.persist_failed`).
   */
  get persistError(): string | undefined {
    return this.#persistError;
  }

  #persistError: string | undefined;

  #persist(): void {
    if (this.#file === undefined || this.#readOnly) return;
    const entries = [...this.#known].map(([pid, start]) => ({ pid, start }));
    try {
      fs.mkdirSync(path.dirname(this.#file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${this.#file}.tmp`, `${JSON.stringify(entries)}\n`, { mode: 0o600 });
      fs.renameSync(`${this.#file}.tmp`, this.#file);
      this.#persistError = undefined;
    } catch (error) {
      this.#persistError = `${this.#file}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}
