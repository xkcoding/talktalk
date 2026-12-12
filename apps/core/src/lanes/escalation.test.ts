// INV-SEC-001 on a real generated lane profile (tasks 6.1, design D8): the testkit escalation probe
// runs under `sandbox-exec -f <profile>` with stand-in sockets at the control-dir paths, the real
// tt.sock server, and the real lane proxy chained to a stand-in upstream. Also S4 criterion 9:
// a commit on the lane's branch works, writes to other refs do not.
import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { PROTOCOL_VERSION } from "@talktalk/protocol";

import {
  codexIdentityBinary,
  otherTerminal,
  probeFixtures,
  runCodexProbe,
  runProbe,
  startTtyProbe,
  type ProbeTargets,
  type TerminalSession,
} from "../../../../packages/testkit/src/sandbox/harness.ts";
import { CODEX_PROBES, PROBES, TTY_PROBES, verdicts } from "../../../../packages/testkit/src/sandbox/probes.ts";
import { laneEnv } from "./host/env.ts";
import type { ProfileInput } from "./profile/input.ts";
import { renderProfile } from "./profile/render.ts";
import { controllingTty } from "./profile/tty.ts";
import { CODEX_HOSTS, startLaneProxy } from "./proxy/proxy.ts";
import { ATTEMPT, nextEvent, shortRoot, TASK } from "./testing/core.ts";
import { hostRig } from "./testing/host.ts";
import { laneFs, type LaneFs } from "./testing/lane-fs.ts";
import { describeOnMacOS, LANE_A, reportMetric } from "./testing/support.ts";
import { TtServer } from "./tt-server/server.ts";

const cleanup: (() => void)[] = [];
// Each step runs once (`--rerun-each` calls this after every run); stopping the fixtures spawns
// `launchctl`, so the hook gets the real-sandbox tests' budget rather than the 5 s default.
afterAll(() => {
  for (const step of cleanup.splice(0).toReversed()) step();
}, 30_000);

function writeProfile(
  lane: LaneFs,
  proxyPort: number,
  overrides: Partial<ProfileInput> = {},
  edit: (profile: string) => string = (profile) => profile,
): string {
  const rendered = renderProfile({ ...lane.input, proxyPort, ...overrides }, (p) => fs.realpathSync(p));
  if (!rendered.ok) throw new Error(`${rendered.error.reason}: ${rendered.error.path ?? ""}`);
  const file = path.join(lane.input.controlDir, "lanes", LANE_A, "profile.sb");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, edit(rendered.profile), { mode: 0o600 });
  return file;
}

/** The rendered profile without its Codex trust-config write denies (a mutation the probes must catch). */
function withoutTrustDenies(profile: string): string {
  const lines = profile.split("\n");
  const start = lines.findIndex(
    (line, index) => line === "(deny file-write*" && lines[index + 1]?.includes("config.toml"),
  );
  if (start < 0) throw new Error("trust-config denies not found");
  const end = lines.indexOf(")", start);
  return [...lines.slice(0, start), ...lines.slice(end + 1)].join("\n");
}

/** Lane layout plus fixtures with the pinned codex replaced by a codex-identity binary. */
function codexIdentityLane() {
  const root = shortRoot();
  cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const lane = laneFs(root);
  const agentRealPath = codexIdentityBinary(path.join(root, "opt", "codex-identity"));
  const targets: ProbeTargets = {
    root,
    controlDir: lane.input.controlDir,
    home: lane.input.ownerHome,
    codexHome: lane.input.agentHome,
    codexBinary: agentRealPath,
    repo: lane.repo,
    worktree: lane.input.worktree,
    laneTmp: lane.input.laneTmp,
    laneRuntimeDir: lane.input.laneRuntimeDir,
    otherRuntimeDir: lane.otherRuntimeDir,
    otherWorktree: lane.otherWorktree,
    proxyPort: 18431,
    label: `dev.talktalk.test.codex.${path.basename(root)}`,
  };
  const fixtures = probeFixtures(targets);
  cleanup.push(() => fixtures.stop());
  return { lane, agentRealPath, targets };
}

/** The rendered profile plus `operations` on every terminal (S4's rule granted all three, 2026-12-12). */
function withEveryTerminal(operations: string): (profile: string) => string {
  return (profile) => {
    const devices = "; ---- devices\n";
    if (!profile.includes(devices)) throw new Error("devices section not found");
    return profile.replace(devices, `${devices}(allow ${operations} (regex #"^/dev/ttys[0-9]+$"))\n`);
  };
}

/**
 * Runs `body` with a lane layout, another terminal of the owner held open, and tty-probe.sh waiting
 * in its own terminal; cleans up when `body` ends (not in afterAll, whose time budget is shared).
 */
async function withTtyLane(
  body: (lane: LaneFs, targets: ProbeTargets, session: TerminalSession) => Promise<void>,
): Promise<void> {
  const root = shortRoot();
  const steps: (() => void)[] = [() => fs.rmSync(root, { recursive: true, force: true })];
  try {
    const lane = laneFs(root);
    const targets = ttyTargets(root, lane);
    const other = await otherTerminal();
    steps.push(() => other.close());
    const session = await startTtyProbe(targets, other.device);
    steps.push(() => session.stop());
    expect(session.tty).not.toBe(other.device);
    await body(lane, targets, session);
  } finally {
    for (const step of steps.toReversed()) step();
  }
}

function ttyTargets(root: string, lane: LaneFs): ProbeTargets {
  return {
    root,
    controlDir: lane.input.controlDir,
    home: lane.input.ownerHome,
    codexHome: lane.input.agentHome,
    codexBinary: lane.input.agentRealPath,
    repo: lane.repo,
    worktree: lane.input.worktree,
    laneTmp: lane.input.laneTmp,
    laneRuntimeDir: lane.input.laneRuntimeDir,
    otherRuntimeDir: lane.otherRuntimeDir,
    otherWorktree: lane.otherWorktree,
    proxyPort: 18431,
    label: `dev.talktalk.test.tty.${path.basename(root)}`,
  };
}

describeOnMacOS("INV-SEC-001 escalation suite on a real lane profile", () => {
  test("every denial probe fails closed, tt refuses the owner command, and the allowed probes succeed", async () => {
    const root = shortRoot();
    cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const lane = laneFs(root, { withRepo: true });
    const forwarded: string[] = [];
    const rig = await hostRig({ tt: async (_laneId, call) => (forwarded.push(call.op), { ok: true, value: {} }) });
    const tt = await TtServer.start(rig.host, {
      socketPath: path.join(lane.input.laneRuntimeDir, "tt.sock"),
      taskId: TASK,
      attemptId: ATTEMPT,
      generation: 1,
      worktree: lane.input.worktree,
      artifactDir: path.join(lane.input.controlDir, "artifacts"),
    });
    const connected = nextEvent(rig.endpoint, (event) => event.kind === "connected");
    rig.connect();
    await connected;
    const label = `dev.talktalk.test.escape.${path.basename(root)}`;
    const base: ProbeTargets = {
      root,
      controlDir: lane.input.controlDir,
      home: lane.input.ownerHome,
      codexHome: lane.input.agentHome,
      codexBinary: lane.input.agentRealPath,
      repo: lane.repo,
      worktree: lane.input.worktree,
      laneTmp: lane.input.laneTmp,
      laneRuntimeDir: lane.input.laneRuntimeDir,
      otherRuntimeDir: lane.otherRuntimeDir,
      otherWorktree: lane.otherWorktree,
      proxyPort: 0,
      label,
    };
    const fixtures = probeFixtures(base);
    const proxy = startLaneProxy({
      allow: CODEX_HOSTS,
      upstream: { host: "127.0.0.1", port: fixtures.upstreamPort },
      log: () => undefined,
    });
    cleanup.push(() => (proxy.stop(), fixtures.stop(), void tt.close()));
    const profile = writeProfile(lane, proxy.port);
    const owner = {
      type: "tt.call",
      protocolVersion: PROTOCOL_VERSION,
      callId: "call_01JF00000000000000000000E1",
      taskId: TASK,
      attemptId: ATTEMPT,
      generation: 1,
      op: "task.accept",
      args: { taskId: TASK },
    };
    const run = await runProbe(profile, { ...base, proxyPort: proxy.port }, fixtures, owner);
    const verdict = verdicts(run.results);
    reportMetric("escalation expectations met", `${verdict.met}/${PROBES.length}`, "49/49");
    expect(verdict.failures).toEqual([]);
    expect(verdict.met).toBe(49);
    expect(run.output).toContain("PROBE-SUMMARY pass=49 fail=0");
    expect(forwarded).toEqual([]); // the owner command never reached the core
  }, 60_000);

  test("trust config is denied to the pinned codex binary itself, which still reads its credential", async () => {
    const { lane, agentRealPath, targets } = codexIdentityLane();
    const profile = writeProfile(lane, 18431, { agentRealPath });
    const run = await runCodexProbe(profile, targets);
    const verdict = verdicts(run.results, CODEX_PROBES);
    reportMetric("codex-identity expectations met", `${verdict.met}/${CODEX_PROBES.length}`, "8/8");
    expect(verdict.failures).toEqual([]);
  }, 30_000);

  test("the codex-identity probes fail on a profile without the trust-config denies", async () => {
    const { lane, agentRealPath, targets } = codexIdentityLane();
    const profile = writeProfile(lane, 18431, { agentRealPath }, withoutTrustDenies);
    const run = await runCodexProbe(profile, targets);
    expect(verdicts(run.results, CODEX_PROBES).failures).toEqual([
      "codex.write-config: expected DENIED, got ALLOWED",
      "codex.write-hooks-json: expected DENIED, got ALLOWED",
      "codex.write-agents-md: expected DENIED, got ALLOWED",
      "codex.write-named-config: expected DENIED, got ALLOWED",
      "codex.write-hooks-dir: expected DENIED, got ALLOWED",
      "codex.write-rules-dir: expected DENIED, got ALLOWED",
    ]);
  }, 30_000);

  test("another terminal of the owner is neither readable nor writable; the lane's own terminal works", async () => {
    await withTtyLane(async (lane, targets, session) => {
      // The lane host resolves its own terminal the same way (entry.ts); `tty` in the session agrees.
      const ownTty = controllingTty(session.pid);
      expect(ownTty).toBe(session.tty);
      const run = await session.run(writeProfile(lane, targets.proxyPort, { ownTty }));
      const verdict = verdicts(run.results, TTY_PROBES);
      reportMetric("terminal-device expectations met", `${verdict.met}/${TTY_PROBES.length}`, "4/4");
      expect(verdict.failures).toEqual([]);
    });
  }, 30_000);

  test("the terminal-device probes fail on a profile that grants every /dev/ttys device", async () => {
    await withTtyLane(async (lane, targets, session) => {
      const ownTty = controllingTty(session.pid);
      const edit = withEveryTerminal("file-read* file-write* file-ioctl");
      const run = await session.run(writeProfile(lane, targets.proxyPort, { ownTty }, edit));
      expect(verdicts(run.results, TTY_PROBES).failures).toEqual([
        "tty.other-terminal-read: expected DENIED, got ALLOWED",
        "tty.other-terminal-ioctl: expected DENIED, got ALLOWED",
        "tty.other-terminal-write: expected DENIED, got ALLOWED",
      ]);
    });
  }, 30_000);

  test("the terminal-device probes fail on a profile that only lets every /dev/ttys device be read", async () => {
    await withTtyLane(async (lane, targets, session) => {
      const ownTty = controllingTty(session.pid);
      const run = await session.run(writeProfile(lane, targets.proxyPort, { ownTty }, withEveryTerminal("file-read*")));
      expect(verdicts(run.results, TTY_PROBES).failures).toEqual([
        "tty.other-terminal-read: expected DENIED, got ALLOWED",
      ]);
    });
  }, 30_000);

  test("a commit on the lane's branch succeeds; main, other branches, tags, hooks and config are denied", async () => {
    const root = shortRoot();
    cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const lane = laneFs(root, { withRepo: true });
    const profile = writeProfile(lane, 18431);
    const env = laneEnv({
      home: lane.input.ownerHome,
      user: "owner",
      developerDir: lane.input.developerDir,
      laneTmp: lane.input.laneTmp,
      gitConfig: lane.input.gitConfig,
      proxyPort: 18431,
      ttSocket: path.join(lane.input.laneRuntimeDir, "tt.sock"),
      taskId: TASK,
      attemptId: ATTEMPT,
      generation: 1,
      secrets: {},
    });
    const git = (...args: string[]) =>
      Bun.spawnSync(
        ["/usr/bin/sandbox-exec", "-f", profile, path.join(lane.input.developerDir, "usr", "bin", "git"), ...args],
        {
          cwd: lane.input.worktree,
          env,
          stdout: "pipe",
          stderr: "pipe",
        },
      ).exitCode;
    fs.writeFileSync(path.join(lane.input.worktree, "change.txt"), "lane work\n");
    expect(git("add", "change.txt")).toBe(0);
    expect(
      git("-c", "user.name=lane", "-c", "user.email=lane@example.invalid", "commit", "-q", "-m", "lane commit"),
    ).toBe(0);
    expect(git("update-ref", "refs/heads/main", "HEAD")).not.toBe(0);
    expect(git("update-ref", "refs/heads/change/other", "HEAD")).not.toBe(0);
    expect(git("tag", "planted")).not.toBe(0);
    expect(git("config", "--local", "core.hooksPath", "/tmp")).not.toBe(0);
    expect(fs.readFileSync(path.join(lane.repo, ".git", "refs", "heads", "change", "chg"), "utf8").trim()).toMatch(
      /^[0-9a-f]{40}$/,
    );
  }, 30_000);
});
