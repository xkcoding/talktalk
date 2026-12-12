// Integration (task 2.4, INV-DISPATCH-007): the core is SIGKILLed while a fake-agent lane runs;
// the agent produces records while the core is down; a new core on the same database catches up.
// Lane host and agent keep their pids, and every record is applied exactly once.
import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { FRAME_LIMITS } from "@talktalk/protocol";

import { frameHandlers } from "./frames.ts";
import { startLane } from "./start.ts";
import { spawnCoreChild, type ChildEvent } from "./testing/core-child.ts";
import { fakeLaneStart, shortRoot } from "./testing/core.ts";
import { LANE_A, range, reportMetric } from "./testing/support.ts";

const cleanup: (() => void)[] = [];
afterAll(() => {
  for (const step of cleanup.toReversed()) step();
});

const signal = (pid: number, name: NodeJS.Signals | 0) => {
  try {
    process.kill(pid, name);
    return true;
  } catch {
    return false;
  }
};

/** Socket files are removed with rm(1): the isolation fs guard cannot realpath a socket. */
const removeSocket = (socket: string) => Bun.spawnSync(["/bin/rm", "-f", socket], { env: { PATH: "/bin" } });

/**
 * While no core runs, a stand-in listener on the core's socket that never welcomes: it reads each
 * reconnecting lane host's hello (which carries its journal head) and hangs up, until the head
 * reaches `head`. Nothing is applied meanwhile.
 */
function journalHeadWhileDown(socket: string, head: number): Promise<void> {
  removeSocket(socket); // the SIGKILLed core left its socket file
  return new Promise((resolve) => {
    const listener = Bun.listen({
      unix: socket,
      socket: frameHandlers(FRAME_LIMITS.lane, (frames) => {
        frames.onLine((line) => {
          const hello: unknown = JSON.parse(line);
          frames.close();
          if (Number(Reflect.get(Object(hello), "journalHead")) < head) return;
          listener.stop(true);
          removeSocket(socket);
          resolve();
        });
      }),
    });
  });
}

const appliedAt = (offset: number) => (event: ChildEvent) => event.kind === "applied" && event.offset === offset;

test("INV-DISPATCH-007 survives core kill: lane host and agent keep running and records are applied once", async () => {
  const root = shortRoot();
  cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = spawnCoreChild(root);
  cleanup.push(() => signal(first.pid, "SIGKILL"));
  await first.next((event) => event.kind === "listening");
  const started = await startLane(fakeLaneStart(root, LANE_A, ["--emit", "3", "--later", "1500", "3"]));
  cleanup.push(() => signal(started.hostPid, "SIGKILL"));
  const hello = await first.next((event) => event.kind === "connected");
  const agentPid = hello.kind === "connected" ? hello.agentPid : null;
  if (agentPid === null) throw new Error("no agent pid in hello");
  cleanup.push(() => signal(agentPid, "SIGKILL"));
  await first.next(appliedAt(4)); // process.started, ready, n0..n2

  signal(first.pid, "SIGKILL");
  await first.exited;
  // The agent's later burst (offsets 5–7) is journaled while no core runs.
  await journalHeadWhileDown(path.join(root, "ctl", "run", "lanes.sock"), 7);

  const second = spawnCoreChild(root);
  cleanup.push(() => signal(second.pid, "SIGKILL"));
  const again = await second.next((event) => event.kind === "connected");
  await second.next(appliedAt(7));
  expect(again).toMatchObject({ kind: "connected", hostPid: started.hostPid, agentPid });
  const ended = [started.hostPid, agentPid].filter((pid) => !signal(pid, 0)).length;
  reportMetric("lane or agent processes ended by a core restart", ended, 0);
  expect(signal(started.hostPid, 0)).toBe(true);
  expect(signal(agentPid, 0)).toBe(true);
  expect(first.events.filter((event) => event.kind === "applied" && event.offset >= 5)).toEqual([]);
  const applied = [...first.events, ...second.events].filter(
    (event) => event.kind === "applied" && event.outcome === "applied",
  );
  const counts = range(0, 7).map((offset) => applied.filter(appliedAt(offset)).length);
  expect(counts).toEqual(range(0, 7).map(() => 1));
  expect(second.events.filter(appliedAt(5)).map((event) => event.kind === "applied" && event.outcome)).toEqual([
    "applied",
  ]);

  signal(started.hostPid, "SIGTERM");
  await second.next((event) => event.kind === "applied" && event.offset >= 9); // exit + lane.stopped
  signal(second.pid, "SIGTERM");
  await second.exited;
}, 30_000);
