// Fenced writes (task 2.2, INV-LANE-002): current lease, newest claim epoch per outbox row,
// written / refused / failed results, `out` journal records ordered against agent lines.
import { describe, expect, test } from "bun:test";

import type { EffectId } from "@talktalk/protocol";

import type { FramePort } from "../frames.ts";
import { nextEvent } from "../testing/core.ts";
import { hostRig, type HostRig } from "../testing/host.ts";
import { LANE_A } from "../testing/support.ts";
import { WriteFence } from "./fence.ts";

const R: EffectId = "effect_01JF00000000000000000000R1";
const S: EffectId = "effect_01JF00000000000000000000S1";

async function connected(): Promise<HostRig> {
  const rig = await hostRig();
  await rig.host.startAgent();
  const ready = nextEvent(rig.endpoint, (event) => event.kind === "connected");
  rig.connect();
  await ready;
  return rig;
}

/** Waits until the agent's echo of `text` was applied by the core. */
const echoed = (rig: HostRig, text: string) =>
  nextEvent(
    rig.endpoint,
    (event) => event.kind === "applied" && event.record.dir === "in" && event.record.line.includes(text),
  );

function zombiePort() {
  const lines: ((line: string) => void)[] = [];
  const sent: Record<string, unknown>[] = [];
  const port: FramePort = {
    closed: false,
    send: (frame) => sent.push({ ...frame }),
    close: () => undefined,
    onLine: (listener) => lines.push(listener),
    onClose: () => undefined,
  };
  return Object.assign(port, {
    sent,
    deliver: (frame: object) => {
      for (const listener of lines) listener(JSON.stringify(frame));
    },
  });
}

const agentLines = (rig: HostRig) =>
  rig.journal
    .after(-1)
    .flatMap((record) => (record.dir === "in" && record.line.includes('"got"') ? [JSON.parse(record.line).got] : []));

describe("INV-LANE-002 fenced outbound writes", () => {
  test("a write with a claim epoch older than the newest seen for its row is refused and not sent", async () => {
    const rig = await connected();
    const first = echoed(rig, "epoch-3");
    expect(await rig.endpoint.write(LANE_A, { outboxId: R, claimEpoch: 3, line: "epoch-3" })).toEqual({
      written: true,
    });
    await first;
    expect(await rig.endpoint.write(LANE_A, { outboxId: R, claimEpoch: 2, line: "epoch-2" })).toEqual({
      written: false,
      code: "stale_epoch",
    });
    const third = echoed(rig, "epoch-4");
    expect(await rig.endpoint.write(LANE_A, { outboxId: R, claimEpoch: 4, line: "epoch-4" })).toEqual({
      written: true,
    });
    await third;
    expect(agentLines(rig)).toEqual(["epoch-3", "epoch-4"]);
  });

  test("the write is journaled with its outbox id and claim epoch before the agent's answer to it", async () => {
    const rig = await connected();
    const answer = echoed(rig, "hello");
    await rig.endpoint.write(LANE_A, { outboxId: S, claimEpoch: 1, line: "hello" });
    await answer;
    const records = rig.journal.after(-1);
    const out = records.find((record) => record.dir === "out");
    const reply = records.find((record) => record.dir === "in" && record.line.includes("hello"));
    expect(out).toMatchObject({ dir: "out", outboxId: S, claimEpoch: 1, line: "hello" });
    expect((out?.offset ?? Infinity) < (reply?.offset ?? -1)).toBe(true);
  });

  test("a write after the agent's stdin closed fails and is not retried", async () => {
    const rig = await connected();
    rig.host.agent?.process.write('{"cmd":"exit","code":0}\n');
    const exited = nextEvent(
      rig.endpoint,
      (event) => event.kind === "applied" && event.record.dir === "meta" && event.record.event === "process.exited",
    );
    await exited;
    expect(await rig.endpoint.write(LANE_A, { outboxId: R, claimEpoch: 1, line: "late" })).toEqual({
      written: false,
      code: "lane_closed",
    });
    expect(rig.journal.after(-1).filter((record) => record.dir === "out")).toEqual([]);
  });

  test("a write on a connection whose lease was superseded is refused and never reaches the agent", async () => {
    const rig = await hostRig();
    await rig.host.startAgent();
    // A half-open old connection that still delivers frames after the host moved on.
    const zombie = zombiePort();
    rig.host.attach(zombie);
    zombie.deliver({
      type: "lane.welcome",
      coreVersion: "x",
      protocolVersion: { major: 1, minor: 0 },
      ackedOffset: -1,
    });
    const fresh = nextEvent(rig.endpoint, (event) => event.kind === "connected");
    rig.connect();
    await fresh;
    expect(rig.host.lease).toBe(2);
    zombie.deliver({ type: "lane.write", outboxId: R, claimEpoch: 9, line: "from-zombie" });
    await Promise.resolve();
    expect(zombie.sent.filter((frame) => frame["type"] === "lane.writeResult")).toEqual([
      expect.objectContaining({
        outboxId: R,
        claimEpoch: 9,
        written: false,
        error: expect.objectContaining({ code: "stale_epoch" }),
      }),
    ]);
    expect(rig.journal.after(-1).filter((record) => record.dir === "out")).toEqual([]);
    expect(new WriteFence().admit(0, R, 1)).toEqual({ ok: true });
  });

  test("without a lane host the core gets no_lane_host and nothing is sent", async () => {
    const rig = await hostRig();
    expect(await rig.endpoint.write(LANE_A, { outboxId: R, claimEpoch: 1, line: "x" })).toEqual({
      written: false,
      code: "no_lane_host",
    });
  });
});
