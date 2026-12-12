// stopAllLaneHosts and the command tree kill (task 2.6).
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { drive } from "../../kernel/fakes.ts";
import { openJournalFile } from "../journal/file.ts";
import { Journal } from "../journal/journal.ts";
import { hashToken, journalPath, membersPath, writeLaneRecord } from "../records.ts";
import { startLane } from "../start.ts";
import { stopAllLaneHosts } from "../stop-all.ts";
import { fakeLaneStart, nextEvent, shortRoot, startTestCore } from "../testing/core.ts";
import { hostRig, type HostRig } from "../testing/host.ts";
import { LANE_A, LANE_B } from "../testing/support.ts";
import { killCommandTree } from "./stop.ts";
import { descendants, systemProcessTable, type ProcessTable } from "./tree.ts";

const leftovers: number[] = [];
const roots: string[] = [];
afterAll(() => {
  for (const pid of leftovers.filter(alive)) process.kill(pid, "SIGKILL");
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Resolves with the next `n` applied agent lines containing `text`. */
function appliedLines(rig: HostRig, text: string, n: number): Promise<string[]> {
  const lines: string[] = [];
  return new Promise((resolve) => {
    const off = rig.endpoint.onEvent((event) => {
      if (event.kind !== "applied" || event.record.dir !== "in" || !event.record.line.includes(text)) return;
      lines.push(event.record.line);
      if (lines.length < n) return;
      off();
      resolve(lines);
    });
  });
}

/** A live process that is not `ps` (the lane hosts sweep membership with it). */
function isAgent(pid: number): boolean {
  const comm = Bun.spawnSync(["/bin/ps", "-o", "comm=", "-p", String(pid)], {
    stdout: "pipe",
    env: { PATH: "/usr/bin:/bin" },
  })
    .stdout.toString()
    .trim();
  return comm !== "" && !/(^|\/)ps$/.test(comm);
}

const byNumber = (a: number, b: number) => a - b;
const pidsOf = (lines: readonly string[], key: string) =>
  lines.map((line) => Number(JSON.parse(line)[key])).toSorted(byNumber);

describe("tree kill", () => {
  test("tree kill: every descendant of the agent dies, in any process group, and the agent keeps running", async () => {
    const rig = await hostRig();
    const agent = await rig.host.startAgent();
    const ready = nextEvent(rig.endpoint, (event) => event.kind === "connected");
    rig.connect();
    await ready;
    const spawned = appliedLines(rig, '"spawned"', 2);
    agent.write('{"cmd":"spawn","newGroup":false}\n');
    agent.write('{"cmd":"spawn","newGroup":true}\n');
    const children = pidsOf(await spawned, "spawned");
    leftovers.push(...children);
    const rows = systemProcessTable.list();
    expect(descendants(rows, agent.pid).toSorted(byNumber)).toEqual(children);
    expect(new Set(children.map((pid) => rows.find((row) => row.pid === pid)?.pgid)).size).toBe(2);
    expect((await rig.endpoint.processes(LANE_A, "list"))?.toSorted(byNumber)).toEqual(children);
    const reaped = appliedLines(rig, '"reaped"', 2);
    const killed = await drive(rig.ports.time, killCommandTree(rig.host, rig.ports.scheduler));
    expect(killed.toSorted(byNumber)).toEqual(children);
    expect(pidsOf(await reaped, "reaped")).toEqual(children);
    expect(alive(agent.pid)).toBe(true);
    expect(rig.host.agent?.running).toBe(true);
    const meta = rig.journal.after(-1).filter((record) => record.dir === "meta" && record.event === "tree.killed");
    expect(meta.map((record) => (record.dir === "meta" ? record.detail : {}))).toEqual([{ pids: killed }]);
  });
});

/** A detached `/bin/sleep` in its own session, killed after the suite if still alive. */
function sleeper(): number {
  const proc = Bun.spawn(["/bin/sleep", "600"], { detached: true, stdio: ["ignore", "ignore", "ignore"], env: {} });
  proc.unref();
  leftovers.push(proc.pid);
  return proc.pid;
}

const startOf = (pid: number) => systemProcessTable.list().find((row) => row.pid === pid)?.start ?? "";

describe("stopAllLaneHosts", () => {
  test("stopAll: two running lanes are stopped without a core; journals end with the exit record", async () => {
    const root = shortRoot();
    roots.push(root);
    const controlDir = path.join(root, "ctl");
    const core = await startTestCore({ root });
    const hosts: number[] = [];
    for (const laneId of [LANE_A, LANE_B]) {
      const ready = nextEvent(
        core.endpoint,
        (event) => event.kind === "applied" && event.laneId === laneId && event.record.dir === "in",
      );
      const started = await startLane(fakeLaneStart(root, laneId));
      leftovers.push(started.hostPid);
      hosts.push(started.hostPid);
      await ready;
    }
    core.stop(); // the core job was booted out
    // The lane hosts' own transient `ps` (membership sweeps) are not agents.
    const agents = hosts.flatMap((pid) => descendants(systemProcessTable.list(), pid)).filter(isAgent);
    leftovers.push(...agents);
    expect(agents).toHaveLength(2);
    const result = await stopAllLaneHosts(controlDir);
    expect(result.stopped.toSorted()).toEqual([LANE_A, LANE_B].toSorted());
    expect(result.incomplete).toEqual([]);
    expect([...hosts, ...agents].filter(alive)).toEqual([]);
    for (const laneId of [LANE_A, LANE_B]) {
      const last = Journal.open(openJournalFile(journalPath(controlDir, laneId)))
        .after(-1)
        .at(-1);
      expect(last?.dir === "meta" ? last.event : last?.dir).toBe("process.exited");
    }
  }, 20_000);

  test("stopAll: recorded survivors of a lane whose host already died are reaped, by incarnation", async () => {
    const root = shortRoot();
    roots.push(root);
    const controlDir = path.join(root, "ctl");
    writeLaneRecord(controlDir, {
      laneId: LANE_A,
      tokenHash: hashToken("t"),
      hostPid: null,
      hostStart: null,
      agentRealPath: null,
    });
    const [survivor, bystander] = [sleeper(), sleeper()];
    // The dead host had recorded `survivor`; `bystander` holds a pid the lane once had, as another process.
    const recorded = [
      { pid: survivor, start: startOf(survivor) },
      { pid: bystander, start: "Thu Jan  1 00:00:00 1970" },
    ];
    fs.writeFileSync(membersPath(controlDir, LANE_A), JSON.stringify(recorded));
    expect(await stopAllLaneHosts(controlDir)).toEqual({ stopped: [LANE_A], incomplete: [] });
    expect(alive(survivor)).toBe(false);
    expect(alive(bystander)).toBe(true);
    const last = Journal.open(openJournalFile(journalPath(controlDir, LANE_A)))
      .after(-1)
      .at(-1);
    expect(last?.dir === "meta" ? last.event : last?.dir).toBe("process.exited");
  }, 20_000);

  test("stopAll: discovering a child never overwrites a member the host recorded after uninstall's read", async () => {
    const root = shortRoot();
    roots.push(root);
    const controlDir = path.join(root, "ctl");
    writeLaneRecord(controlDir, {
      laneId: LANE_A,
      tokenHash: hashToken("t"),
      hostPid: null,
      hostStart: null,
      agentRealPath: null,
    });
    // `first` has a child uninstall discovers by its parent; `late` is recorded by the host after
    // uninstall read the file and before that discovery.
    const parent = Bun.spawn(["/bin/sh", "-c", "/bin/sleep 600 </dev/null >/dev/null 2>&1 & echo $!; wait"], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
      env: {},
    });
    parent.unref();
    const first = parent.pid;
    const reader = parent.stdout.getReader();
    const child = Number(new TextDecoder().decode((await reader.read()).value).trim());
    reader.releaseLock();
    const late = sleeper();
    leftovers.push(first, child);
    const file = membersPath(controlDir, LANE_A);
    fs.writeFileSync(file, JSON.stringify([{ pid: first, start: startOf(first) }]));
    let recorded = false;
    const processes: ProcessTable = {
      list: () => {
        if (!recorded) {
          recorded = true;
          const entries = [first, late].map((each) => ({ pid: each, start: startOf(each) }));
          fs.writeFileSync(file, JSON.stringify(entries));
        }
        return systemProcessTable.list();
      },
      kill: (pid, signal) => systemProcessTable.kill(pid, signal),
    };
    expect(await stopAllLaneHosts(controlDir, { processes })).toEqual({ stopped: [LANE_A], incomplete: [] });
    expect([first, child, late].filter(alive)).toEqual([]);
  }, 20_000);

  test("stopAll: a member recorded after the membership was first read is reaped too", async () => {
    const root = shortRoot();
    roots.push(root);
    const controlDir = path.join(root, "ctl");
    writeLaneRecord(controlDir, {
      laneId: LANE_A,
      tokenHash: hashToken("t"),
      hostPid: null,
      hostStart: null,
      agentRealPath: null,
    });
    const [first, late] = [sleeper(), sleeper()];
    const file = membersPath(controlDir, LANE_A);
    fs.writeFileSync(file, JSON.stringify([{ pid: first, start: startOf(first) }]));
    // The late member is recorded (by a host still writing) once uninstall has read the file.
    let recorded = false;
    const processes: ProcessTable = {
      list: () => systemProcessTable.list(),
      kill: (pid, signal) => {
        if (!recorded) {
          recorded = true;
          const entries = [first, late].map((each) => ({ pid: each, start: startOf(each) }));
          fs.writeFileSync(file, JSON.stringify(entries));
        }
        return systemProcessTable.kill(pid, signal);
      },
    };
    expect(await stopAllLaneHosts(controlDir, { processes })).toEqual({ stopped: [LANE_A], incomplete: [] });
    expect([first, late].filter(alive)).toEqual([]);
  }, 20_000);

  test("stopAll: when members keep being recorded past the re-read rounds, cleanup is reported incomplete", async () => {
    const root = shortRoot();
    roots.push(root);
    const controlDir = path.join(root, "ctl");
    writeLaneRecord(controlDir, {
      laneId: LANE_A,
      tokenHash: hashToken("t"),
      hostPid: null,
      hostStart: null,
      agentRealPath: null,
    });
    const file = membersPath(controlDir, LANE_A);
    const chain = [sleeper()];
    const record = () => fs.writeFileSync(file, JSON.stringify(chain.map((pid) => ({ pid, start: startOf(pid) }))));
    record();
    // A writer that records a new live member each time uninstall signals the last one.
    const signalled = new Set<number>();
    const processes: ProcessTable = {
      list: () => systemProcessTable.list(),
      kill: (pid, signal) => {
        if ((signal === "SIGTERM" || signal === "SIGKILL") && pid === chain.at(-1) && !signalled.has(pid)) {
          signalled.add(pid);
          chain.push(sleeper());
          record();
        }
        return systemProcessTable.kill(pid, signal);
      },
    };
    const result = await stopAllLaneHosts(controlDir, { processes });
    const last = chain.at(-1) ?? 0;
    expect(result).toEqual({ stopped: [], incomplete: [{ laneId: LANE_A, survivors: [last] }] });
    expect(alive(last)).toBe(true);
  }, 30_000);

  test("stopAll: with nothing running it returns an empty list and changes nothing", async () => {
    const root = shortRoot();
    roots.push(root);
    const controlDir = path.join(root, "ctl");
    fs.mkdirSync(controlDir, { recursive: true });
    const before = fs.readdirSync(root, { recursive: true });
    expect(await stopAllLaneHosts(controlDir)).toEqual({ stopped: [], incomplete: [] });
    expect(fs.readdirSync(root, { recursive: true })).toEqual(before);
  });
});
