// Uninstall support (design D9, spec "All lane hosts stop on uninstall"): `setsid` lane hosts
// survive `launchctl bootout` of the core (S4), so daemon-lifecycle calls this after the owner
// confirmed ending running lanes. It needs no serving core: it reads the lane records, asks each
// live lane host to stop (SIGTERM runs the lane stop sequence), and after the stop bound reaps
// (host/reap.ts) the lane host and every lane member it recorded (`members.json`, plus anything
// in the lane host's session group), journaling the exit itself when the lane host could not.
import type { LaneId } from "@talktalk/protocol";

import { systemPorts, type Scheduler } from "../kernel/ports.ts";
import { LaneMembers } from "./host/members.ts";
import { reap } from "./host/reap.ts";
import { STOP_BOUND_MS } from "./host/stop.ts";
import { systemProcessTable, type ProcessTable } from "./host/tree.ts";
import { openJournalFile } from "./journal/file.ts";
import { Journal } from "./journal/journal.ts";
import { hostAlive, journalPath, listLaneRecords, membersPath, type LaneRecord } from "./records.ts";

export interface StopAllOptions {
  readonly boundMs?: number;
  readonly scheduler?: Scheduler;
  readonly processes?: ProcessTable;
  readonly clock?: { wallMs(): number; monotonicMs(): number };
}

const POLL_MS = 100;

/**
 * Stops every live lane host recorded under `controlDir` and reaps the recorded members of every
 * lane, including lanes whose host already died (their survivors are found through
 * `members.json`, incarnation-checked); returns the lane ids where it stopped or killed anything.
 */
export async function stopAllLaneHosts(controlDir: string, options: StopAllOptions = {}): Promise<LaneId[]> {
  const ports = systemPorts();
  const scheduler = options.scheduler ?? ports.scheduler;
  const processes = options.processes ?? systemProcessTable;
  const bound = options.boundMs ?? STOP_BOUND_MS * 2;
  const targets = listLaneRecords(controlDir).map((record) => {
    const members = new LaneMembers(processes, { file: membersPath(controlDir, record.laneId), readOnly: true });
    const live = hostAlive(record);
    if (live && record.hostPid !== null) {
      members.add(record.hostPid); // its session group holds the agent and commands it did not regroup
      members.sweep();
      processes.kill(record.hostPid, "SIGTERM");
    }
    return { record, members, live };
  });
  const sleep = () => new Promise<void>((resolve) => scheduler.after(POLL_MS, resolve));
  for (let waited = 0; waited < bound && targets.some(({ record }) => hostAlive(record)); waited += POLL_MS)
    await sleep();
  const stopped: LaneId[] = [];
  for (const { record, members, live } of targets) {
    const forced = live && hostAlive(record);
    const killed = await reapUntilStable(controlDir, record, members, { processes, scheduler });
    if (forced || killed > 0) journalForcedExit(controlDir, record, options.clock ?? ports.clock);
    if (live || killed > 0) stopped.push(record.laneId);
  }
  return stopped;
}

/** Rounds of reap + re-read of `members.json` before uninstall gives up on a lane. */
const REREAD_ROUNDS = 8;

/**
 * Reaps the lane's members, then re-reads `members.json` (a host that was still recording when
 * uninstall first read it, or is recording until it exits, may have added members) and reaps
 * again, until a read adds nothing; the lane host is stopped or dead by now, so the file settles.
 */
async function reapUntilStable(
  controlDir: string,
  record: LaneRecord,
  members: LaneMembers,
  ports: { readonly processes: ProcessTable; readonly scheduler: Scheduler },
): Promise<number> {
  let killed = 0;
  for (let round = 0; round < REREAD_ROUNDS; round += 1) {
    killed += (await reap({ members, ...ports, boundMs: STOP_BOUND_MS })).length;
    const fresh = new LaneMembers(ports.processes, { file: membersPath(controlDir, record.laneId), readOnly: true });
    if (!members.adopt(fresh.known)) break;
  }
  return killed;
}

/** The lane host is gone, so this is the only writer: end its journal with the forced exit. */
function journalForcedExit(controlDir: string, record: LaneRecord, clock: { wallMs(): number; monotonicMs(): number }) {
  const file = openJournalFile(journalPath(controlDir, record.laneId));
  try {
    const journal = Journal.open(file);
    const last = journal.after(journal.head - 1).at(-1);
    if (last?.dir === "meta" && last.event === "process.exited") return;
    const detail = { code: null, signal: "SIGKILL", by: "stopAllLaneHosts" };
    const at = { wallMs: clock.wallMs(), monoMs: clock.monotonicMs() };
    journal.append({ dir: "meta", event: "process.exited", detail }, Math.max(1, journal.lastConnEpoch), at);
  } catch {
    // An unwritable journal is reported by the caller's next probe; the processes are gone.
  } finally {
    file.close();
  }
}
