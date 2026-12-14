// The production lane-host composition: launch settings parsing, and on macOS a sandboxed lane
// with its filtering proxy, explicit environment and pinned stand-in agent.
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { otherTerminal } from "../../../../../packages/testkit/src/sandbox/harness.ts";
import { SocketFrames } from "../frames.ts";
import { controllingTty } from "../profile/tty.ts";
import { hashToken, writeLaneRecord } from "../records.ts";
import { ATTEMPT, nextEvent, shortRoot, startTestCore, TASK } from "../testing/core.ts";
import { laneFs } from "../testing/lane-fs.ts";
import { describeOnMacOS, LANE_A } from "../testing/support.ts";
import { laneHostMain, parseLaunch, startSandboxedLaneHost, type LaneLaunch } from "./entry.ts";
import type { LaneEnvelope } from "./envelope.ts";

const roots: string[] = [];
const stops: (() => Promise<void> | void)[] = [];
afterAll(async () => {
  for (const stop of stops) await stop();
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function launchFor(root: string): { launch: LaneLaunch; input: ReturnType<typeof laneFs>["input"] } {
  const { input } = laneFs(root);
  const { proxyPort: _ignored, ownTty: _determinedByHost, ...profile } = input;
  return {
    input,
    launch: { profile, sandboxPolicy: "externalSandbox", allowHosts: ["registry.npmjs.org"], user: "owner" },
  };
}

describe("launch settings", () => {
  test("a complete launch parses; a missing or mistyped field is refused", () => {
    const root = shortRoot();
    roots.push(root);
    const { launch } = launchFor(root);
    const json = JSON.parse(JSON.stringify(launch));
    expect(parseLaunch(json)).toEqual(launch);
    expect(parseLaunch({ ...json, sandboxPolicy: 3 })).toBeUndefined();
    expect(parseLaunch({ ...json, profile: { ...json.profile, agentKind: "claude" } })).toBeUndefined();
    expect(parseLaunch({ ...json, profile: { ...json.profile, otherLanes: [{ worktree: 1 }] } })).toBeUndefined();
  });
});

/** Every rule of `profile` naming a `/dev/ttys*` device. */
const ttyRules = (profile: string): string[] => profile.split("\n").filter((rule) => rule.includes("ttys"));
const ownTtyRule = (device: string): string => `(allow file-read* file-write* file-ioctl (literal "${device}"))`;

async function setupHost() {
  const root = shortRoot();
  roots.push(root);
  const { launch, input } = launchFor(root);
  const token = path.join(input.controlDir, "run", "owner.token");
  const core = await startTestCore({ root, controlDir: input.controlDir });
  fs.writeFileSync(token, "stand-in owner token\n", { mode: 0o600 });
  fs.writeFileSync(
    input.agentRealPath,
    [
      "#!/bin/sh",
      `if /bin/cat "${token}" >/dev/null 2>&1; then t=read; else t=denied; fi`,
      'printf \'{"ownerFile":"%s","proxy":"%s","tt":"%s"}\\n\' "$t" "$HTTPS_PROXY" "$TT_SOCKET"',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const hostToken = "c".repeat(64);
  writeLaneRecord(input.controlDir, {
    laneId: LANE_A,
    tokenHash: hashToken(hostToken),
    hostPid: null,
    hostStart: null,
    agentRealPath: input.agentRealPath,
  });
  const envelope: LaneEnvelope = {
    laneId: LANE_A,
    taskId: TASK,
    attemptId: ATTEMPT,
    generation: 1,
    token: hostToken,
    controlDir: input.controlDir,
    coreSocket: core.socket,
    agent: { argv: [input.agentRealPath], env: {}, cwd: input.worktree },
    secrets: {},
    launch: {},
  };
  return { core, launch, input, envelope };
}

/**
 * Starts the production sandboxed lane host for a fresh lane with a stand-in agent that reports
 * whether it read the owner token, and its proxy and tt socket; returns that report and the profile.
 */
async function runHost(
  edit: (launch: LaneLaunch) => LaneLaunch = (launch) => launch,
  terminalOf?: (pid: number) => string | null,
): Promise<{ reported: unknown; profile: string; input: ReturnType<typeof laneFs>["input"] }> {
  const { core, launch, input, envelope } = await setupHost();
  const line = nextEvent(core.endpoint, (event) => event.kind === "applied" && event.record.dir === "in");
  const running = await startSandboxedLaneHost(envelope, edit(launch), () => undefined, terminalOf);
  stops.push(async () => {
    await running.stop("shutdown").catch(() => undefined);
    core.stop();
  });
  const event = await line;
  const reported: unknown = JSON.parse(
    event.kind === "applied" && event.record.dir === "in" ? event.record.line : "{}",
  );
  const profile = fs.readFileSync(path.join(input.controlDir, "lanes", LANE_A, "profile.sb"), "utf8");
  return { reported, profile, input };
}

/** The launch as it arrives in an envelope (JSON through parseLaunch) with an `ownTty` it must not carry. */
function claimingTerminal(device: string): (launch: LaneLaunch) => LaneLaunch {
  return (launch) => {
    const parsed = parseLaunch(
      JSON.parse(JSON.stringify({ ...launch, profile: { ...launch.profile, ownTty: device } })),
    );
    if (parsed === undefined) throw new Error("launch with ownTty did not parse");
    return parsed;
  };
}

describeOnMacOS("sandboxed lane host on macOS", () => {
  test("the pinned agent runs sandboxed with the lane proxy (and its credential) in its environment, and cannot read the token", async () => {
    const { reported, profile, input } = await runHost();
    expect(reported).toEqual({
      ownerFile: "denied",
      // The per-attempt proxy credential is in the URL, and redacted before the journal.
      proxy: expect.stringMatching(/^http:\/\/lane:\[redacted\]@127\.0\.0\.1:\d+$/),
      tt: path.join(input.laneRuntimeDir, "tt.sock"),
    });
    const port = String(reported && typeof reported === "object" ? Reflect.get(reported, "proxy") : "")
      .split(":")
      .at(-1);
    expect(profile).toContain(`(remote ip "localhost:${port}")`);
    // By default the only terminal device granted is the lane host's own controlling terminal, if any.
    const own = controllingTty(process.pid);
    expect(ttyRules(profile)).toEqual(own === null ? [] : [ownTtyRule(own)]);
  }, 30_000);

  test("INV-SEC-001 an ownTty in the envelope never reaches the profile: the host's own terminal does", async () => {
    const claimed = await otherTerminal();
    const own = await otherTerminal();
    stops.push(
      () => claimed.close(),
      () => own.close(),
    );
    const { profile } = await runHost(claimingTerminal(claimed.device), () => own.device);
    expect(ttyRules(profile)).toEqual([ownTtyRule(own.device)]);
  }, 30_000);

  test("INV-SEC-001 a detached lane host (no terminal) grants no terminal device, whatever the envelope says", async () => {
    const claimed = await otherTerminal();
    stops.push(() => claimed.close());
    const { profile } = await runHost(claimingTerminal(claimed.device), () => null);
    expect(ttyRules(profile)).toEqual([]);
  }, 30_000);
});

describeOnMacOS("production entry", () => {
  test("INV-SLICE1-004 laneHostMain ignores launch faults and delivers and reports once", async () => {
    const { core, launch, input, envelope } = await setupHost();
    const log = path.join(input.worktree, "receipts");
    fs.writeFileSync(
      input.agentRealPath,
      [
        "#!/bin/sh",
        "while IFS= read -r line; do",
        '  [ "$line" = end ] && exit 0',
        `  echo "$line" >> "${log}"`,
        "done",
      ].join("\n"),
    );
    const ready = nextEvent(core.endpoint, (event) => event.kind === "connected");
    const read = async () => JSON.stringify({ ...envelope, launch: { ...launch, forwardFault: "before" } });
    // An entry ignoring its reader must fail here, never read the test runner's stdin or exit it.
    const stdin = spyOn(Bun.stdin, "text").mockRejectedValue(new Error("entry ignored the input reader"));
    try {
      const running = await laneHostMain(read);
      try {
        const { NO_FORWARD_HOOKS } = await import("./forward-hooks.ts");
        expect(running.host.forwardHooks).toBe(NO_FORWARD_HOOKS);
        await ready;
        const agent = running.host.agent;
        if (!agent) throw new Error("stand-in did not start");
        const sent = spyOn(SocketFrames.prototype, "send");
        try {
          const ids = { outboxId: "effect_01JF00000000000000000000R1", claimEpoch: 1 } as const;
          expect(await core.endpoint.write(LANE_A, { ...ids, line: "answer" })).toEqual({ written: true });
          // A sentinel on the same pipe drains all preceding writes before the count.
          agent.process.write("end\n");
          expect(await agent.done).toMatchObject({ code: 0 });
          expect(fs.readFileSync(log, "utf8")).toBe("answer\n");
          expect(sent.mock.calls.filter(([frame]) => Reflect.get(frame, "type") === "lane.writeResult")).toEqual([
            [{ type: "lane.writeResult", ...ids, written: true }],
          ]);
        } finally {
          sent.mockRestore();
        }
      } finally {
        await running.stop("shutdown");
      }
    } finally {
      stdin.mockRestore();
      core.stop();
    }
  }, 30_000);
});
