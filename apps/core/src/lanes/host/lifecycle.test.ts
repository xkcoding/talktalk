// Liveness probe, process-exited and lane-lost facts, lane stop (task 2.3).
import { describe, expect, test } from "bun:test";
import path from "node:path";

import { emit, exit, script } from "../../../../../packages/testkit/src/agents/script.ts";
import { STDIO_AGENT_ENTRY } from "../../../../../packages/testkit/src/agents/stdio-agent.ts";
import { drive } from "../../kernel/fakes.ts";
import { nextEvent } from "../testing/core.ts";
import { hostRig, type HostRig } from "../testing/host.ts";
import { LANE_A } from "../testing/support.ts";
import { spawnAgent } from "./agent.ts";

const applied = (rig: HostRig, event: string) =>
  nextEvent(rig.endpoint, (e) => e.kind === "applied" && e.record.dir === "meta" && e.record.event === event);

async function connected(rig: HostRig): Promise<void> {
  const ready = nextEvent(rig.endpoint, (event) => event.kind === "connected");
  rig.connect();
  await ready;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("liveness probe", () => {
  test("probe: a live lane answers with its lane id, connection epoch, last offset and agent state", async () => {
    const rig = await hostRig();
    const agent = await rig.host.startAgent();
    await connected(rig);
    const result = await rig.liveness.probe(LANE_A, 1_000);
    expect(result).toEqual({
      state: "live",
      status: expect.objectContaining({
        laneId: LANE_A,
        connEpoch: 1,
        journalHead: rig.journal.head,
        agentPid: agent.pid,
        agentRunning: true,
        journalAvailable: true,
      }),
    });
  });

  test("probe: a lane host that is gone is reported lost within the bound, with its journal head", async () => {
    const rig = await hostRig({ alive: () => false });
    await rig.host.startAgent();
    rig.host.agent?.process.write('{"cmd":"exit","code":0}\n');
    await rig.host.agent?.done;
    const result = await drive(rig.ports.time, rig.liveness.probe(LANE_A, 2_000));
    expect(result).toEqual({ state: "lost", journalHead: rig.journal.head });
    expect(rig.endpoint.connected(LANE_A)).toBe(false);
  });
});

describe("process exit and lane loss", () => {
  test("exit: the agent exits with code 1 mid-turn; the core gets it and no new agent is started", async () => {
    const turn = script("exit-mid-turn", [emit("turn/started", { turnId: "t1" }), exit(1)]);
    const rig = await hostRig({
      launcher: (dir) => ({
        launch: () => {
          const agent = spawnAgent({
            argv: [process.execPath, STDIO_AGENT_ENTRY],
            env: { PATH: "/usr/bin:/bin" },
            cwd: dir,
          });
          agent.write(`${JSON.stringify({ $fake: "load", script: turn })}\n`);
          return agent;
        },
      }),
    });
    const exited = applied(rig, "process.exited");
    await rig.host.startAgent();
    await connected(rig);
    const event = await exited;
    expect(event.kind === "applied" && event.record.dir === "meta" ? event.record.detail : undefined).toEqual({
      code: 1,
      signal: null,
    });
    const events = rig.journal.after(-1).map((record) => (record.dir === "meta" ? record.event : record.dir));
    expect(events).toEqual(["process.started", "in", "process.exited"]);
    expect(rig.host.agent?.running).toBe(false);
  });

  test("exit: a lane host killed while connected is recorded as lane-lost exactly once", async () => {
    const rig = await hostRig({ alive: () => false });
    await rig.host.startAgent();
    const ready = nextEvent(rig.endpoint, (event) => event.kind === "connected");
    const [hostSide] = rig.connect();
    await ready;
    const lost: string[] = [];
    const first = new Promise<void>((resolve) =>
      rig.liveness.onLost((laneId) => {
        lost.push(laneId);
        resolve();
      }),
    );
    hostSide.close(); // the lane host process died: its socket closed
    await first;
    expect(await rig.liveness.reportLost(LANE_A)).toBe(false);
    expect(lost).toEqual([LANE_A]);
  });
});

describe("lane stop", () => {
  test("stop: no agent process remains, the journal ends with the exit record, and the host exits after its ack", async () => {
    const rig = await hostRig();
    const agent = await rig.host.startAgent();
    await connected(rig);
    expect(rig.endpoint.send(LANE_A, { type: "lane.stop", reason: "task_ended" })).toBe(true);
    await rig.stopped;
    expect(alive(agent.pid)).toBe(false);
    const events = rig.journal.after(-1).map((record) => (record.dir === "meta" ? record.event : record.dir));
    expect(events.at(-1)).toBe("process.exited");
    expect(events.indexOf("lane.stopped")).toBeGreaterThan(events.indexOf("process.started"));
    expect(rig.endpoint.acked(LANE_A)).toBe(rig.journal.head);
    expect(path.basename(rig.controlDir)).toBe("ctl");
  });
});
