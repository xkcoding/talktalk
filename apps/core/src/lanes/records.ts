// Lane records under `<control dir>/lanes/<laneId>/` (design D9): the core writes `host.json`
// (host token hash, lane host pid and start time, pinned agent path) before and after spawning the
// lane host; the journal and acknowledged offset live next to it. The control directory is denied
// to every lane sandbox. Records are files, not store rows: core-store exposes no module tables
// outside registered entities, and uninstall must read them without a serving core.
import { createHash, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isIdOf, type LaneId } from "@talktalk/protocol";

export interface LaneRecord {
  readonly laneId: LaneId;
  /** sha256 of the per-lane host token, hex. The token itself is never stored. */
  readonly tokenHash: string;
  readonly hostPid: number | null;
  /** `ps -o lstart=` of the lane host, to tell it from a later process reusing its pid. */
  readonly hostStart: string | null;
  /** Real path of the agent executable pinned at lane start. */
  readonly agentRealPath: string | null;
}

export const laneDir = (controlDir: string, laneId: LaneId): string => path.join(controlDir, "lanes", laneId);
export const journalPath = (controlDir: string, laneId: LaneId): string =>
  path.join(laneDir(controlDir, laneId), "journal.ndjson");
export const ackedPath = (controlDir: string, laneId: LaneId): string =>
  path.join(laneDir(controlDir, laneId), "acked.json");
/** Every lane process the lane host has seen (host/members.ts), for uninstall without it. */
export const membersPath = (controlDir: string, laneId: LaneId): string =>
  path.join(laneDir(controlDir, laneId), "members.json");
const recordPath = (controlDir: string, laneId: LaneId): string => path.join(laneDir(controlDir, laneId), "host.json");

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export function tokenMatches(token: string, tokenHash: string): boolean {
  const actual = Buffer.from(hashToken(token), "hex");
  const expected = Buffer.from(tokenHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function writeLaneRecord(controlDir: string, record: LaneRecord): void {
  const file = recordPath(controlDir, record.laneId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
}

const nullableNumber = (value: unknown): number | null => (Number.isSafeInteger(value) ? Number(value) : null);
const nullableString = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function readLaneRecord(controlDir: string, laneId: LaneId): LaneRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(recordPath(controlDir, laneId), "utf8"));
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const get = (key: string): unknown => Reflect.get(value, key);
  const tokenHash = get("tokenHash");
  if (get("laneId") !== laneId || typeof tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(tokenHash)) return undefined;
  return {
    laneId,
    tokenHash,
    hostPid: nullableNumber(get("hostPid")),
    hostStart: nullableString(get("hostStart")),
    agentRealPath: nullableString(get("agentRealPath")),
  };
}

/** Every lane with a readable record under the control directory. */
export function listLaneRecords(controlDir: string): LaneRecord[] {
  let names: string[];
  try {
    names = fs.readdirSync(path.join(controlDir, "lanes"));
  } catch {
    return [];
  }
  return names
    .filter((name): name is LaneId => isIdOf("lane", name))
    .toSorted()
    .flatMap((laneId) => readLaneRecord(controlDir, laneId) ?? []);
}

/** Start time of a live process as `ps` prints it; `undefined` when no such process exists. */
export function processStart(pid: number): string | undefined {
  const result = Bun.spawnSync(["/bin/ps", "-o", "lstart=", "-p", String(pid)], {
    stdout: "pipe",
    stderr: "ignore",
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
  });
  const text = result.stdout.toString().trim();
  return result.exitCode === 0 && text !== "" ? text : undefined;
}

/** True when the recorded lane host is the process now running under its pid. */
export function hostAlive(record: LaneRecord): boolean {
  if (record.hostPid === null) return false;
  const start = processStart(record.hostPid);
  return start !== undefined && (record.hostStart === null || start === record.hostStart);
}
