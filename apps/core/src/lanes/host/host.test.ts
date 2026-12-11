// Lane host entry (task 2.1): detached start, authentication with the per-lane token, lease on
// welcome, connection epoch per agent process.
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { PROTOCOL_VERSION } from "@talktalk/protocol";

import { fakePorts } from "../../kernel/fakes.ts";
import { LaneEndpoint } from "../endpoint/endpoint.ts";
import { framePair } from "../frames.ts";
import { hashToken, readLaneRecord, writeLaneRecord } from "../records.ts";
import { startLane } from "../start.ts";
import { fakeLaneStart, nextEvent, shortRoot, startTestCore } from "../testing/core.ts";
import { hostRig, TOKEN_A, TOKEN_B } from "../testing/host.ts";
import { LANE_A, LANE_B, openLaneStore, tempDir } from "../testing/support.ts";

const roots: string[] = [];
const pids: number[] = [];
afterAll(() => {
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

async function endpointWithLanes() {
  const dir = tempDir("auth");
  const controlDir = path.join(dir, "ctl");
  for (const [laneId, token] of [
    [LANE_A, TOKEN_A],
    [LANE_B, TOKEN_B],
  ] as const)
    writeLaneRecord(controlDir, {
      laneId,
      tokenHash: hashToken(token),
      hostPid: null,
      hostStart: null,
      agentRealPath: null,
    });
  const ports = fakePorts();
  const store = await openLaneStore(path.join(controlDir, "core.db"), ports);
  return { store, endpoint: new LaneEndpoint({ store, controlDir, ports, sink: () => ({}) }) };
}

const hello = (laneId: string, token: string) => ({
  type: "lane.hello",
  laneId,
  laneToken: token,
  protocolVersion: PROTOCOL_VERSION,
  hostPid: 4242,
  agentPid: null,
  connEpoch: 1,
  journalHead: -1,
});

describe("lane host authentication", () => {
  test.each([
    ["a wrong token for lane A", LANE_A, "c".repeat(64), "wrong_token"],
    ["lane B's valid token claiming lane A", LANE_A, TOKEN_B, "wrong_token"],
    ["a lane the core never started", "lane_01JF00000000000000000000ZZ", TOKEN_A, "unknown_lane"],
  ])("%s is refused, nothing is applied, and the refusal is audited", async (_name, laneId, token, reason) => {
    const { store, endpoint } = await endpointWithLanes();
    const [host, core] = framePair();
    const seen: string[] = [];
    host.onLine((line) => seen.push(JSON.parse(line).type));
    const refused = nextEvent(endpoint, (event) => event.kind === "refused");
    endpoint.accept(core);
    host.send(hello(laneId, token));
    host.send({
      type: "lane.record",
      record: { offset: 0, connEpoch: 1, dir: "in", line: "{}", at: { wallMs: 0, monoMs: 0 } },
    });
    await refused;
    expect(seen).not.toContain("lane.welcome");
    expect(host.closed).toBe(true);
    expect(store.auditTrail("lane", laneId).map((row) => [row.to, row.reason, row.decider])).toEqual([
      ["refused", reason, "code:lanes.endpoint.authenticate"],
    ]);
    expect(store.auditTrail("lane.record", `${laneId}:0`)).toEqual([]);
  });

  test("the lane's own token is welcomed and its records are applied and acknowledged", async () => {
    const rig = await hostRig();
    await rig.host.startAgent();
    const applied = nextEvent(rig.endpoint, (event) => event.kind === "applied" && event.record.dir === "in");
    rig.connect();
    await applied;
    expect(rig.host.lease).toBe(1);
    expect(rig.endpoint.connected(LANE_A)).toBe(true);
  });

  test("a newer welcomed connection supersedes the older lease and closes it", async () => {
    const rig = await hostRig();
    await rig.host.startAgent();
    const first = nextEvent(rig.endpoint, (event) => event.kind === "connected");
    const [oldPort] = rig.connect();
    await first;
    const second = nextEvent(rig.endpoint, (event) => event.kind === "connected");
    rig.connect();
    await second;
    await Promise.resolve();
    expect(rig.host.lease).toBe(2);
    expect(oldPort.closed).toBe(true);
  });
});

describe("connection epoch per agent process", () => {
  test("every record of a restarted agent carries a higher epoch than the previous process", async () => {
    const rig = await hostRig();
    const first = await rig.host.startAgent();
    expect(await rig.host.startAgent().then(String, String)).toContain("agent_running");
    first.write('{"cmd":"exit","code":0}\n');
    await rig.host.agent?.done;
    await rig.host.startAgent();
    rig.host.agent?.process.write('{"cmd":"exit","code":3}\n');
    await rig.host.agent?.done;
    const epochs = rig.journal
      .after(-1)
      .map((record) => [record.connEpoch, record.dir === "meta" ? record.event : "in"]);
    expect(epochs).toEqual([
      [1, "process.started"],
      [1, "in"],
      [1, "process.exited"],
      [2, "process.started"],
      [2, "in"],
      [2, "process.exited"],
    ]);
  });
});

const ps = (pid: number, field: string) =>
  Bun.spawnSync(["/bin/ps", "-o", `${field}=`, "-p", String(pid)], { stdout: "pipe" })
    .stdout.toString()
    .trim();

describe("detached lane host", () => {
  test("starts in its own session and process group, holds no owner token, and is not started twice", async () => {
    const root = shortRoot();
    roots.push(root);
    const core = await startTestCore({ root });
    const ownerToken = "owner-token-".padEnd(64, "9");
    fs.writeFileSync(path.join(root, "ctl", "run", "owner.token"), ownerToken, { mode: 0o600 });
    const connected = nextEvent(core.endpoint, (event) => event.kind === "connected");
    const started = await startLane(fakeLaneStart(root, LANE_A));
    pids.push(started.hostPid);
    await connected;
    expect(started.started).toBe(true);
    expect(ps(started.hostPid, "pgid")).not.toBe(ps(process.pid, "pgid"));
    expect(ps(started.hostPid, "stat")).toContain("s"); // session leader: setsid()
    expect(ps(started.hostPid, "pgid")).toBe(String(started.hostPid));
    const environment = Bun.spawnSync(["/bin/ps", "eww", "-o", "command=", "-p", String(started.hostPid)], {
      stdout: "pipe",
    }).stdout.toString();
    expect(environment).not.toContain(ownerToken);
    const laneFiles = fs.readdirSync(path.join(root, "ctl", "lanes", LANE_A));
    for (const name of laneFiles)
      expect(fs.readFileSync(path.join(root, "ctl", "lanes", LANE_A, name), "utf8")).not.toContain(ownerToken);
    expect(readLaneRecord(path.join(root, "ctl"), LANE_A)?.hostPid).toBe(started.hostPid);
    const again = await startLane(fakeLaneStart(root, LANE_A));
    expect(again).toEqual({ laneId: LANE_A, hostPid: started.hostPid, started: false });
    core.stop();
  });
});
