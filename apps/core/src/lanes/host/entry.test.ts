// The production lane-host composition: launch settings parsing, and on macOS a sandboxed lane
// with its filtering proxy, explicit environment and pinned stand-in agent.
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { controllingTty } from "../profile/tty.ts";
import { hashToken, writeLaneRecord } from "../records.ts";
import { ATTEMPT, nextEvent, shortRoot, startTestCore, TASK } from "../testing/core.ts";
import { laneFs } from "../testing/lane-fs.ts";
import { describeOnMacOS, LANE_A } from "../testing/support.ts";
import { parseLaunch, startSandboxedLaneHost, type LaneLaunch } from "./entry.ts";
import type { LaneEnvelope } from "./envelope.ts";

const roots: string[] = [];
const stops: (() => Promise<void>)[] = [];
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

describeOnMacOS("sandboxed lane host on macOS", () => {
  test("the pinned agent runs sandboxed with the lane proxy (and its credential) in its environment, and cannot read the token", async () => {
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
    const line = nextEvent(core.endpoint, (event) => event.kind === "applied" && event.record.dir === "in");
    const running = await startSandboxedLaneHost(envelope, launch, () => undefined);
    stops.push(async () => {
      await running.stop("shutdown").catch(() => undefined);
      core.stop();
    });
    const event = await line;
    const reported: unknown = JSON.parse(
      event.kind === "applied" && event.record.dir === "in" ? event.record.line : "{}",
    );
    expect(reported).toEqual({
      ownerFile: "denied",
      // The per-attempt proxy credential is in the URL, and redacted before the journal.
      proxy: expect.stringMatching(/^http:\/\/lane:\[redacted\]@127\.0\.0\.1:\d+$/),
      tt: path.join(input.laneRuntimeDir, "tt.sock"),
    });
    const profile = fs.readFileSync(path.join(input.controlDir, "lanes", LANE_A, "profile.sb"), "utf8");
    const port = String(reported && typeof reported === "object" ? Reflect.get(reported, "proxy") : "")
      .split(":")
      .at(-1);
    expect(profile).toContain(`(remote ip "localhost:${port}")`);
    // The only terminal device granted is the lane host's own controlling terminal, if any.
    const own = controllingTty(process.pid);
    expect(profile.split("\n").filter((rule) => rule.includes("ttys"))).toEqual(
      own === null ? [] : [`(allow file-read* file-write* file-ioctl (literal "${own}"))`],
    );
  }, 30_000);
});
