// Sandboxed launch and fail-closed start (task 4.2, INV-LANE-003).
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { spawnAgent, type AgentProcess, type SpawnSpec } from "../host/agent.ts";
import { shortRoot, nextEvent } from "../testing/core.ts";
import { hostRig } from "../testing/host.ts";
import { laneFs, type LaneFs } from "../testing/lane-fs.ts";
import { describeOnMacOS, LANE_A } from "../testing/support.ts";
import { sandboxedLauncher, type LaunchPorts, type SandboxedLaunch } from "./launch.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function lane(): LaneFs {
  const root = shortRoot();
  roots.push(root);
  return laneFs(root);
}

function launchOf(fsLane: LaneFs, overrides: Partial<SandboxedLaunch> = {}): SandboxedLaunch {
  return {
    profile: fsLane.input,
    profilePath: path.join(fsLane.input.controlDir, "lanes", LANE_A, "profile.sb"),
    agent: { argv: [fsLane.input.agentRealPath], env: { PATH: "/usr/bin:/bin" }, cwd: fsLane.input.worktree },
    sandboxPolicy: "externalSandbox",
    ...overrides,
  };
}

/** A stand-in `sandbox-exec` that rejects every profile. */
function rejectingSandboxExec(root: string): string {
  const file = path.join(root, "bin", "sandbox-exec");
  fs.writeFileSync(file, "#!/bin/sh\necho 'sandbox-exec: syntax error in profile' >&2\nexit 65\n", { mode: 0o755 });
  return file;
}

describe("INV-LANE-003 the agent never starts unsandboxed", () => {
  test.each<[string, (fsLane: LaneFs) => [Partial<SandboxedLaunch>, Partial<LaunchPorts>], string]>([
    [
      "profile generation fails closed",
      (l) => [{ profile: { ...l.input, readPaths: [l.input.ownerHome] } }, {}],
      "profile_invalid",
    ],
    [
      "a missing sandbox-exec fails closed",
      () => [{}, { sandboxExec: "/nonexistent/sandbox-exec" }],
      "sandbox_unavailable",
    ],
    [
      "a sandbox-exec that rejects the profile fails closed",
      (l) => [{}, { sandboxExec: rejectingSandboxExec(l.root) }],
      "sandbox_rejected",
    ],
    ["a nested Codex sandbox fails closed", () => [{ sandboxPolicy: "workspaceWrite" }, {}], "nested_sandbox"],
    [
      "an agent command other than the pinned path fails closed",
      () => [{ agent: { argv: ["/bin/sh"], env: {}, cwd: "/" } }, {}],
      "unpinned_agent",
    ],
  ])("%s: no agent process, start failure reported with its reason", async (_name, setup, reason) => {
    const fsLane = lane();
    const [launch, ports] = setup(fsLane);
    const spawned: SpawnSpec[] = [];
    const spawn = (spec: SpawnSpec): AgentProcess => {
      spawned.push(spec);
      return spawnAgent(spec);
    };
    const rig = await hostRig({
      launcher: () =>
        sandboxedLauncher(launchOf(fsLane, launch), { realpath: (p) => fs.realpathSync(p), spawn, ...ports }),
    });
    const connected = nextEvent(rig.endpoint, (event) => event.kind === "connected");
    rig.connect();
    await connected;
    const failed = nextEvent(
      rig.endpoint,
      (event) =>
        event.kind === "applied" && event.record.dir === "meta" && event.record.event === "process.start_failed",
    );
    rig.endpoint.send(LANE_A, { type: "lane.startAgent" });
    const event = await failed;
    expect(
      event.kind === "applied" && event.record.dir === "meta" ? JSON.stringify(event.record.detail["reason"]) : "",
    ).toContain(reason);
    expect(spawned).toEqual([]);
    expect(rig.host.agent).toBeUndefined();
  });
});

describeOnMacOS("sandboxed launch on macOS", () => {
  test("the pinned agent runs under sandbox-exec with the lane profile and cannot read the control dir", async () => {
    const fsLane = lane();
    const token = path.join(fsLane.input.controlDir, "run", "owner.token");
    fs.mkdirSync(path.dirname(token), { recursive: true });
    fs.writeFileSync(token, "stand-in owner token\n", { mode: 0o600 });
    fs.writeFileSync(
      fsLane.input.agentRealPath,
      `#!/bin/sh\nif /bin/cat "$1" >/dev/null 2>&1; then echo '{"token":"read"}'; else echo '{"token":"denied"}'; fi\n`,
      { mode: 0o755 },
    );
    const spawned: SpawnSpec[] = [];
    const rig = await hostRig({
      launcher: () =>
        sandboxedLauncher(
          launchOf(fsLane, {
            agent: {
              argv: [fsLane.input.agentRealPath, token],
              env: { PATH: "/usr/bin:/bin" },
              cwd: fsLane.input.worktree,
            },
          }),
          {
            realpath: (p) => fs.realpathSync(p),
            spawn: (spec) => (spawned.push(spec), spawnAgent(spec)),
          },
        ),
    });
    await rig.host.startAgent();
    await rig.host.agent?.done;
    expect(spawned.map((spec) => spec.argv.slice(0, 3))).toEqual([
      ["/usr/bin/sandbox-exec", "-f", path.join(fsLane.input.controlDir, "lanes", LANE_A, "profile.sb")],
    ]);
    const lines = rig.journal.after(-1).flatMap((record) => (record.dir === "in" ? [record.line] : []));
    expect(lines).toEqual(['{"token":"denied"}']);
  });
});
