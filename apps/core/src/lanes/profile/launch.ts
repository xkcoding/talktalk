// The sandboxed agent launcher (spec "Profile generation fails closed", "Agent launched inside the
// sandbox"): the agent starts only as `sandbox-exec -f <lane profile> <pinned agent> …`, after the
// profile rendered, validated, was written, and `sandbox-exec` accepted it. Any failure throws a
// LaunchError before an agent process exists; there is no unsandboxed fallback (INV-LANE-003).
import fs from "node:fs";
import path from "node:path";

import { LaunchError, spawnAgent, type AgentLauncher, type AgentProcess, type SpawnSpec } from "../host/agent.ts";
import type { ProfileInput } from "./input.ts";
import { checkSandboxPolicy } from "./pin.ts";
import { renderProfile } from "./render.ts";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export interface SandboxedLaunch {
  readonly profile: ProfileInput;
  /** Where the profile is written (in the lane's control-dir record, which the lane cannot read). */
  readonly profilePath: string;
  /** The agent command; `argv[0]` must be the pinned real path the profile names. */
  readonly agent: SpawnSpec;
  /** Codex sandbox policy the adapter will request; only `externalSandbox` is accepted. */
  readonly sandboxPolicy: string;
}

export interface LaunchPorts {
  readonly realpath: (p: string) => string;
  readonly sandboxExec?: string;
  readonly spawn?: (spec: SpawnSpec) => AgentProcess;
}

/** Validates, renders, writes and pre-flights the profile; returns the sandboxed spawn spec. */
export function prepareSandboxedSpawn(launch: SandboxedLaunch, ports: LaunchPorts): SpawnSpec {
  const sandboxExec = ports.sandboxExec ?? SANDBOX_EXEC;
  const policy = checkSandboxPolicy(launch.sandboxPolicy);
  if (!policy.ok) throw new LaunchError("nested_sandbox", policy.reason);
  if (launch.agent.argv[0] !== launch.profile.agentRealPath)
    throw new LaunchError("unpinned_agent", "the agent command is not the pinned real path");
  const rendered = renderProfile(launch.profile, ports.realpath);
  if (!rendered.ok)
    throw new LaunchError(
      "profile_invalid",
      `${rendered.error.reason}${rendered.error.path === undefined ? "" : `: ${rendered.error.path}`}`,
    );
  try {
    fs.accessSync(sandboxExec, fs.constants.X_OK);
  } catch {
    throw new LaunchError("sandbox_unavailable", `${sandboxExec} is missing`);
  }
  fs.mkdirSync(path.dirname(launch.profilePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${launch.profilePath}.tmp`, rendered.profile, { mode: 0o600 });
  fs.renameSync(`${launch.profilePath}.tmp`, launch.profilePath);
  const preflight = Bun.spawnSync([sandboxExec, "-f", launch.profilePath, "/usr/bin/true"], {
    stdout: "ignore",
    stderr: "pipe",
    env: { PATH: "/usr/bin:/bin" },
  });
  if (preflight.exitCode !== 0)
    throw new LaunchError("sandbox_rejected", preflight.stderr.toString().trim().slice(0, 200));
  return {
    argv: [sandboxExec, "-f", launch.profilePath, ...launch.agent.argv],
    env: launch.agent.env,
    cwd: launch.agent.cwd,
  };
}

/** The production launcher: every launch re-checks and re-writes the profile. */
export function sandboxedLauncher(launch: SandboxedLaunch, ports: LaunchPorts): AgentLauncher {
  return { launch: () => (ports.spawn ?? spawnAgent)(prepareSandboxedSpawn(launch, ports)) };
}
