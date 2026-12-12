// Lane stop reaps every lane process (spec "Lane stop", design D9): command processes that ignore
// SIGTERM, children left behind by an agent that already exited, and a double-fork + setsid
// survivor the membership sweep saw while its intermediate lived. Stop starts the kill even when
// the journal cannot be written.
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import type { JournalFile } from "../journal/file.ts";
import { nextEvent } from "../testing/core.ts";
import { hostRig, type HostRig } from "../testing/host.ts";
import { LANE_A, tempDir } from "../testing/support.ts";
import { systemProcessTable } from "./tree.ts";

const leftovers: number[] = [];
afterAll(() => {
  for (const pid of leftovers) Bun.spawnSync(["/bin/kill", "-9", String(pid)]);
});

/** Live (non-zombie) processes with `pid`, per `ps`. */
const live = (pid: number): boolean =>
  Bun.spawnSync(["/bin/ps", "-o", "stat=", "-p", String(pid)], { stdout: "pipe", env: { PATH: "/usr/bin:/bin" } })
    .stdout.toString()
    .trim()
    .replace(/^Z.*$/, "") !== "";

/** Resolves with the next applied agent line containing `text`, parsed. */
function appliedLine(rig: HostRig, text: string): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const off = rig.endpoint.onEvent((event) => {
      if (event.kind !== "applied" || event.record.dir !== "in" || !event.record.line.includes(text)) return;
      off();
      resolve(JSON.parse(event.record.line));
    });
  });
}

async function connectedRig(options: Parameters<typeof hostRig>[0] = {}) {
  const rig = await hostRig({ stopBoundMs: 500, ...options });
  const agent = await rig.host.startAgent();
  const ready = nextEvent(rig.endpoint, (event) => event.kind === "connected");
  rig.connect();
  await ready;
  return { rig, agent };
}

async function spawnChild(rig: HostRig, agent: { write(text: string): void }, command: object): Promise<number> {
  const spawned = appliedLine(rig, '"spawned"');
  agent.write(`${JSON.stringify({ cmd: "spawn", ...command })}\n`);
  const pid = Number((await spawned)["spawned"]);
  leftovers.push(pid);
  return pid;
}

const SWEEP_TICK_MS = 1_000;

describe("lane stop reaps every lane process", () => {
  test("stop: a command process that ignores SIGTERM dies even though the agent exits at once", async () => {
    const { rig, agent } = await connectedRig();
    const stubborn = await spawnChild(rig, agent, { ignoreTerm: true });
    expect(rig.endpoint.send(LANE_A, { type: "lane.stop", reason: "task_ended" })).toBe(true);
    await rig.stopped;
    await agent.exited;
    expect(live(stubborn)).toBe(false);
  }, 10_000);

  test("stop: children of an agent that already exited are killed", async () => {
    const { rig, agent } = await connectedRig();
    const orphan = await spawnChild(rig, agent, { newGroup: false });
    rig.ports.time.advance(SWEEP_TICK_MS); // a membership sweep while the agent runs
    const exited = nextEvent(
      rig.endpoint,
      (event) => event.kind === "applied" && event.record.dir === "meta" && event.record.event === "process.exited",
    );
    agent.write('{"cmd":"exit","code":0}\n');
    await exited;
    expect(live(orphan)).toBe(true);
    expect(rig.endpoint.send(LANE_A, { type: "lane.stop", reason: "task_ended" })).toBe(true);
    await rig.stopped;
    expect(live(orphan)).toBe(false);
  }, 10_000);

  test("stop: a double-fork + setsid survivor seen by a membership sweep is killed", async () => {
    const { rig, agent } = await connectedRig();
    const daemonized = appliedLine(rig, '"daemon"');
    agent.write('{"cmd":"daemonize"}\n');
    const { daemon, intermediate } = await daemonized;
    const survivor = Number(daemon);
    leftovers.push(survivor, Number(intermediate));
    rig.ports.time.advance(SWEEP_TICK_MS); // a membership sweep while the intermediate lives
    const released = appliedLine(rig, '"released"');
    agent.write('{"cmd":"release"}\n');
    await released;
    const row = systemProcessTable.list().find((entry) => entry.pid === survivor);
    expect(row?.ppid).not.toBe(agent.pid); // re-parented: no live parent links it to the lane
    expect(row?.pgid).toBe(survivor); // its own session and process group
    expect(rig.endpoint.send(LANE_A, { type: "lane.stop", reason: "task_ended" })).toBe(true);
    await rig.stopped;
    expect(live(survivor)).toBe(false);
  }, 10_000);

  test("stop: a command that ignores SIGTERM and keeps forking leaves no process behind", async () => {
    const { rig, agent } = await connectedRig({ stopBoundMs: 300 });
    const log = path.join(tempDir("forker"), "pids");
    fs.writeFileSync(log, "");
    const started = appliedLine(rig, '"forker"');
    agent.write(`${JSON.stringify({ cmd: "forker", log })}\n`);
    leftovers.push(Number((await started)["forker"]));
    rig.ports.time.advance(SWEEP_TICK_MS); // a membership sweep while it forks
    expect(rig.endpoint.send(LANE_A, { type: "lane.stop", reason: "task_ended" })).toBe(true);
    await rig.stopped;
    const sleepers = fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map(Number);
    leftovers.push(...sleepers);
    expect(sleepers.length).toBeGreaterThan(0);
    // One table read, not one `ps` per sleeper: there can be hundreds, and the run is under load.
    const running = new Set(systemProcessTable.list().map((row) => row.pid));
    expect(sleepers.filter((pid) => running.has(pid))).toEqual([]);
  }, 10_000);

  test("stop: the kill starts within the bound even when the journal cannot be written", async () => {
    const state = { fail: false };
    const failing = (real: JournalFile): JournalFile => ({
      read: () => real.read(),
      truncate: (length) => real.truncate(length),
      append(bytes) {
        if (state.fail) throw new Error("ENOSPC: no space left on device");
        real.append(bytes);
      },
    });
    const { rig, agent } = await connectedRig({ file: failing });
    const child = await spawnChild(rig, agent, { newGroup: true });
    state.fail = true; // disk full
    expect(rig.endpoint.send(LANE_A, { type: "lane.stop", reason: "task_ended" })).toBe(true);
    await agent.exited;
    await rig.stopped;
    expect(live(child)).toBe(false);
    expect(rig.host.options.journal.available).toBe(false);
  }, 10_000);
});
