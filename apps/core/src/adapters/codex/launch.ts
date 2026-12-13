import { isPlainObject } from "@talktalk/protocol";

import { refuse, type OpResult, type SessionIdentity } from "../contract.ts";
import { readinessForLaunch, type DriverReadiness } from "./driver-readiness.ts";

const OVERRIDES = [
  "features.hooks=false",
  "plugins._default.enabled=false",
  "features.plugins=false",
  "features.apps=false",
  "features.memories=false",
  "skills.include_instructions=false",
  "skills.bundled.enabled=false",
  "cloud.skills.enabled=false",
  "features.skill_catalog_deltas=false",
  "notify=[]",
] as const;

export interface LaunchContext {
  readonly identity: SessionIdentity;
  readonly cwd: string;
  /** Constructed by the host from its explicit settings and authorized secret injection. */
  readonly env: Readonly<Record<string, string>>;
  readonly profile: {
    readonly validated: boolean;
    readonly laneId: string;
    readonly connEpoch: number;
    readonly agentRealPath: string;
  };
}

export interface CodexLaunch {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

/** Encode exactly one TOML key segment, never a dotted path supplied by a server name. */
function tomlKey(name: string): string | undefined {
  if (name.length === 0 || name.length > 512 || !name.isWellFormed()) return undefined;
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    if (code < 32 || code === 127) return undefined;
  }
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name);
}

/** Called with an in-memory CLI result; only names and transport kinds survive into the argv. */
export function isolationArguments(
  inventory: unknown,
  mode: "standard" | "contract" = "standard",
): OpResult<readonly string[]> {
  if (!Array.isArray(inventory) || inventory.length > 1024) return refuse("not_ready", "invalid_mcp_inventory");
  const names = new Set<string>();
  const simple: string[] = [];
  const quoted: string[] = [];
  for (const value of inventory) {
    if (!isPlainObject(value)) return refuse("not_ready", "invalid_mcp_inventory");
    const name = value["name"];
    const transport = value["transport"];
    if (typeof name !== "string" || names.has(name) || !isPlainObject(transport))
      return refuse("not_ready", "invalid_mcp_inventory");
    const key = tomlKey(name);
    if (key === undefined) return refuse("not_ready", "invalid_mcp_name");
    names.add(name);
    let table: string;
    if (transport["type"] === "stdio") table = '{enabled=false, command="/usr/bin/false"}';
    else if (transport["type"] === "streamable_http") table = '{enabled=false, url="http://127.0.0.1:9/"}';
    else return refuse("not_ready", "unknown_mcp_transport");
    if (key === name) simple.push(`mcp_servers.${key}=${table}`);
    else quoted.push(`${key}=${table}`);
  }
  // 0.177.3 config/src/overrides.rs splits paths on every dot, without TOML quoting.
  // Only the RHS parses TOML. Set the parent once, before adding simple child keys.
  const overrides: string[] = [...OVERRIDES];
  if (mode === "contract") overrides.push("allow_login_shell=false");
  if (quoted.length) overrides.push(`mcp_servers={${quoted.join(", ")}}`);
  overrides.push(...simple);
  return { ok: true, value: overrides.flatMap((value) => ["-c", value]) };
}

/** The same validated lane profile and explicit environment must contain both CLI invocations. */
export async function prepareLaunch(
  context: LaunchContext,
  inspect: (command: CodexLaunch) => Promise<{ readonly exitCode: number; readonly stdout: string }>,
  readiness: DriverReadiness,
  mode: "standard" | "contract" = "standard",
): Promise<OpResult<CodexLaunch>> {
  if (!readinessForLaunch(readiness, context)) return refuse("not_ready", "driver_version_proof_required");
  const { identity, profile, env, cwd } = context;
  if (
    !profile.validated ||
    profile.laneId !== identity.laneId ||
    profile.connEpoch !== identity.connEpoch ||
    !profile.agentRealPath.startsWith("/")
  ) {
    return refuse("not_ready", "validated_lane_profile_required");
  }
  if (
    !cwd.startsWith("/") ||
    !env["HOME"]?.startsWith("/") ||
    !env["TMPDIR"]?.startsWith("/") ||
    !env["PATH"] ||
    Object.hasOwn(env, "CODEX_HOME")
  ) {
    return refuse("not_ready", "explicit_lane_environment_required");
  }
  // Snapshot the caller's configuration: later mutation cannot change what launches.
  const base = { executable: profile.agentRealPath, cwd, env: { ...env } };
  try {
    const list = await inspect({ ...base, argv: ["mcp", "list", "--json"] });
    if (list.exitCode !== 0 || list.stdout.length > 4 * 1024 * 1024) return refuse("not_ready", "mcp_inventory_failed");
    const inventory: unknown = JSON.parse(list.stdout);
    const args = isolationArguments(inventory, mode);
    return args.ok ? { ok: true, value: { ...base, argv: ["app-server", ...args.value] } } : args;
  } catch {
    return refuse("not_ready", "mcp_inventory_failed");
  }
}
