// The production `lane-host` entry (wired into `main.ts` by daemon-lifecycle, C6): reads the
// envelope from stdin, starts the lane's filtering proxy, and runs the lane host with the
// sandboxed launcher — the only launcher production composes (INV-LANE-003). The agent gets the
// explicit S4 environment; the profile names the proxy's port. SIGTERM runs the lane stop.
import fs from "node:fs";
import path from "node:path";

import { systemPorts } from "../../kernel/ports.ts";
import type { ProfileInput } from "../profile/input.ts";
import { sandboxedLauncher } from "../profile/launch.ts";
import { controllingTty } from "../profile/tty.ts";
import { CODEX_HOSTS, startLaneProxy, type UpstreamProxy } from "../proxy/proxy.ts";
import { laneDir } from "../records.ts";
import { laneEnv } from "./env.ts";
import { parseEnvelope, type LaneEnvelope } from "./envelope.ts";
import type { ForwardHooks } from "./forward-hooks.ts";
import { lineRedactor } from "./redact.ts";
import { runLaneHost, type RunningLaneHost } from "./run.ts";

/** `envelope.launch` for a sandboxed Codex lane. */
export interface LaneLaunch {
  /** The profile inputs except the proxy port and the own terminal, which the lane host determines. */
  readonly profile: Omit<ProfileInput, "proxyPort" | "ownTty">;
  readonly sandboxPolicy: string;
  /** Mandate network hosts, in addition to the agent kind's model hosts. */
  readonly allowHosts: readonly string[];
  readonly upstream?: UpstreamProxy;
  readonly ttShimDir?: string;
  readonly user: string;
}

type Obj = Readonly<Record<string, unknown>>;
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

/** Shape check only; the profile validator checks every path before anything starts. */
export function parseLaunch(value: Obj): LaneLaunch | undefined {
  const { profile, sandboxPolicy, allowHosts, upstream, ttShimDir, user } = value;
  if (!isObj(profile) || typeof sandboxPolicy !== "string" || !strings(allowHosts) || typeof user !== "string")
    return undefined;
  const otherLanes = profile["otherLanes"];
  const laneKeys = ["worktree", "runtimeDir", "laneTmp", "adminDir"];
  if (!strings(profile["readPaths"]) || !strings(profile["execPaths"]) || !Array.isArray(otherLanes)) return undefined;
  if (!otherLanes.every((lane) => isObj(lane) && laneKeys.every((key) => typeof lane[key] === "string")))
    return undefined;
  const keys = [
    "laneId",
    "worktree",
    "laneTmp",
    "gitCommonDir",
    "worktreeAdminDir",
    "branch",
    "laneRuntimeDir",
    "gitConfig",
  ];
  const more = ["controlDir", "ownerHome", "developerDir", "agentHome", "agentRealPath"];
  if (![...keys, ...more].every((key) => typeof profile[key] === "string") || profile["agentKind"] !== "codex")
    return undefined;
  if (
    upstream !== undefined &&
    (!isObj(upstream) || typeof upstream["host"] !== "string" || !Number.isSafeInteger(upstream["port"]))
  )
    return undefined;
  if (ttShimDir !== undefined && typeof ttShimDir !== "string") return undefined;
  // Every field was checked above; the profile validator re-checks the values themselves.
  const parsed: unknown = { profile, sandboxPolicy, allowHosts, upstream, ttShimDir, user };
  return isLaneLaunch(parsed) ? parsed : undefined;
}

const isLaneLaunch = (value: unknown): value is LaneLaunch => isObj(value);

export async function startSandboxedLaneHost(
  envelope: LaneEnvelope,
  launch: LaneLaunch,
  /** Ends the process after a stop (default: exit 0). */
  exit?: () => void,
  /** Resolves a process's controlling terminal (a port for tests; production: `controllingTty`). */
  terminalOf: (pid: number) => string | null = controllingTty,
  forwardHooks?: ForwardHooks,
): Promise<RunningLaneHost> {
  const ports = systemPorts();
  // Per attempt: a process that outlives this lane cannot use a later lane's proxy (design D9).
  const proxyCredential = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");
  const proxy = startLaneProxy({
    allow: [...CODEX_HOSTS, ...launch.allowHosts],
    credential: proxyCredential,
    ...(launch.upstream === undefined ? {} : { upstream: launch.upstream }),
    log: () => undefined,
  });
  // The agent shares this process's controlling terminal; the profile grants that device only, and
  // none when the lane host is detached by `setsid` (production), whatever the envelope says.
  const profile: ProfileInput = { ...launch.profile, proxyPort: proxy.port, ownTty: terminalOf(process.pid) };
  const env = laneEnv({
    home: profile.ownerHome,
    user: launch.user,
    developerDir: profile.developerDir,
    ...(launch.ttShimDir === undefined ? {} : { ttShimDir: launch.ttShimDir }),
    laneTmp: profile.laneTmp,
    gitConfig: profile.gitConfig,
    proxyPort: proxy.port,
    proxyCredential,
    ttSocket: path.join(profile.laneRuntimeDir, "tt.sock"),
    taskId: envelope.taskId,
    attemptId: envelope.attemptId,
    generation: envelope.generation,
    secrets: envelope.secrets,
  });
  const launcher = sandboxedLauncher(
    {
      profile,
      profilePath: path.join(laneDir(envelope.controlDir, envelope.laneId), "profile.sb"),
      agent: { argv: envelope.agent.argv, env: { ...env, ...envelope.agent.env }, cwd: envelope.agent.cwd },
      sandboxPolicy: launch.sandboxPolicy,
    },
    { realpath: (p) => fs.realpathSync(p) },
  );
  return runLaneHost({
    envelope,
    launcher,
    ...(forwardHooks === undefined ? {} : { forwardHooks }),
    redact: lineRedactor({ ...envelope.secrets, TALKTALK_PROXY_CREDENTIAL: proxyCredential }),
    clock: ports.clock,
    scheduler: ports.scheduler,
    hostPid: process.pid,
    tt: { socketPath: path.join(profile.laneRuntimeDir, "tt.sock"), worktree: profile.worktree },
    ...(exit === undefined ? {} : { exit: () => (proxy.stop(), exit()) }),
  });
}

/** The CLI owns stdin, SIGTERM and process exit. An embedded reader leaves shutdown to its caller. */
export async function laneHostMain(input?: () => Promise<string>): Promise<RunningLaneHost> {
  const envelope = parseEnvelope(await (input === undefined ? Bun.stdin.text() : input()));
  const launch = envelope === undefined ? undefined : parseLaunch(envelope.launch);
  if (envelope === undefined || launch === undefined) process.exit(64);
  const running = await startSandboxedLaneHost(envelope, launch, input === undefined ? undefined : () => undefined);
  if (input === undefined) process.on("SIGTERM", () => void running.stop("shutdown"));
  return running;
}
