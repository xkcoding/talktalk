import { test, expect } from "bun:test";
import fs from "node:fs";

import { fakePorts } from "../kernel/fakes.ts";
import { hashToken, processStart, writeLaneRecord } from "../lanes/records.ts";
import { compileCore, connect, launch, Service, shortRoot } from "./service-fixture.ts";
import { childEnv, readSettings } from "./settings.ts";

async function competingStarts(program: string) {
  const root = shortRoot();
  const starts = [launch(root, program), launch(root, program)];
  try {
    const outcomes = await Promise.allSettled(starts.map((s) => s.ready));
    const served = starts.filter((_, i) => outcomes[i]?.status === "fulfilled");
    expect(served).toHaveLength(1);
    const { client } = await connect(root);
    for (const start of served) start.child.kill("SIGTERM");
    await client.closed;
    for (const start of starts) expect(await start.child.exited).toBe(served.includes(start) ? 0 : 1);
    return served.length;
  } finally {
    for (const { child } of starts) {
      child.kill();
      await child.exited;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function lane(root: string, index: number) {
  const proc = Bun.spawn(["/bin/cat"], {
    detached: true,
    env: childEnv(readSettings(root)),
    stdin: "pipe",
    stdout: "pipe",
  });
  const laneId = fakePorts(index + 1).ids.id("lane");
  writeLaneRecord(root, {
    laneId,
    hostPid: proc.pid,
    hostStart: processStart(proc.pid) ?? null,
    agentRealPath: null,
    tokenHash: hashToken(laneId),
  });
  return proc;
}

if (process.platform === "darwin")
  test("daemon acceptance counts with fake supervisor and real cores", async () => {
    const program = compileCore();
    let single = 0;
    for (let n = 0; n < 20; n++) if ((await competingStarts(program)) === 1) single++;
    const service = new Service();
    const lanes = Array.from({ length: 3 }, (_, i) => lane(service.root, i));
    try {
      const env = childEnv(readSettings(service.root));
      const child = Bun.spawnSync(["/usr/bin/env"], { env });
      expect(child.exitCode).toBe(0);
      const vars = child.stdout.toString().trim().split("\n");
      expect(vars).toContain("PATH=/usr/bin:/bin");
      const foreign = vars.filter((line) => !line.startsWith("PATH=")).length;
      await service.install();
      let repaired = 0,
        alive = 0;
      for (let trial = 0; trial < 5; trial++) {
        const pid = service.pid;
        await service.crash();
        const { client } = await connect(service.root);
        if (service.pid !== pid) repaired++;
        client.close();
        if (trial === 0) await service.update();
        if (trial === 3) await service.stop();
        if (trial < 4) {
          const list = Bun.spawnSync([program, "lanes", "list"], { env: { TALKTALK_CONTROL_DIR: service.root } });
          expect(list.exitCode).toBe(0);
          const ids: unknown = JSON.parse(list.stdout.toString());
          expect(ids).toHaveLength(3);
          if (lanes.every((l) => l.exitCode === null && l.signalCode === null)) alive++;
        }
        if (trial === 3) await service.restart();
      }
      await service.stop();
      console.log(
        `single serving process ${single}/20 | 3/3 lanes alive ${alive}/4 | SIGKILL repairs ${repaired}/5 | foreign keys ${foreign}`,
      );
      expect({ single, alive, repaired, foreign }).toEqual({
        single: 20,
        alive: 4,
        repaired: 5,
        foreign: 0,
      });
    } finally {
      for (const l of lanes) {
        l.kill();
        await l.exited;
      }
      await service.close();
    }
  }, 120000);

if (process.platform === "darwin")
  test("INV-DAEMON-004 the registered PID answers after the compiled core stops", async () => {
    const program = compileCore();
    const service = new Service();
    const child = lane(service.root, 42);
    const stamp = processStart(child.pid);
    try {
      expect(stamp).toBeTruthy();
      await service.install();
      const before = Bun.spawnSync([program, "lanes", "list"], { env: { TALKTALK_CONTROL_DIR: service.root } });
      expect(JSON.parse(before.stdout.toString())).toEqual([fakePorts(43).ids.id("lane")]);
      await service.stop();
      expect(processStart(child.pid)).toEqual(stamp);
      await child.stdin.write("still alive\n");
      await child.stdin.flush();
      const answer = await child.stdout.getReader().read();
      expect(new TextDecoder().decode(answer.value)).toBe("still alive\n");
    } finally {
      child.kill();
      await child.exited;
      await service.close();
    }
  }, 30000);
