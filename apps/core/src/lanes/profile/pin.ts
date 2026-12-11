// Agent binary pinning and the nested-sandbox refusal (spec "Codex binary path pinned at lane
// start", "Outer profile is the only Seatbelt layer"). At each lane start the configured codex path
// is resolved to its real path, checked to be an executable file of a pinned or opted-in version,
// and recorded; the profile and the launch use exactly that path. Seatbelt cannot nest (S4: exit
// 71), so Codex must run with `externalSandbox` inside the lane profile.
import fs from "node:fs";

export type PinResult =
  | { readonly ok: true; readonly realPath: string; readonly version: string }
  | { readonly ok: false; readonly reason: string };

export interface PinPorts {
  readonly realpath: (p: string) => string;
  /** The binary's reported version (`<binary> --version`), run outside any lane. */
  readonly version: (realPath: string) => string | undefined;
}

const systemPinPorts: PinPorts = {
  realpath: (p) => fs.realpathSync(p),
  version(realPath) {
    const result = Bun.spawnSync([realPath, "--version"], {
      stdout: "pipe",
      stderr: "ignore",
      env: { PATH: "/usr/bin:/bin" },
    });
    const match = /(\d+\.\d+\.\d+)/.exec(result.stdout.toString());
    return result.exitCode === 0 ? match?.[1] : undefined;
  },
};

/** Resolves and pins the agent binary; refuses unless its version is one of `allowedVersions`. */
export function pinAgentBinary(
  configured: string,
  allowedVersions: readonly string[],
  ports: PinPorts = systemPinPorts,
): PinResult {
  let realPath: string;
  try {
    realPath = ports.realpath(configured);
  } catch {
    return { ok: false, reason: `agent binary ${configured} does not resolve` };
  }
  try {
    const stat = fs.statSync(realPath);
    fs.accessSync(realPath, fs.constants.X_OK);
    if (!stat.isFile()) return { ok: false, reason: `agent binary ${realPath} is not a file` };
  } catch {
    return { ok: false, reason: `agent binary ${realPath} is not an executable file` };
  }
  const version = ports.version(realPath);
  if (version === undefined) return { ok: false, reason: `agent binary ${realPath} reports no version` };
  if (!allowedVersions.includes(version))
    return { ok: false, reason: `agent version ${version} is neither pinned nor opted in` };
  return { ok: true, realPath, version };
}

/** The only Codex sandbox policy a lane accepts; anything else would nest Seatbelt. */
const REQUIRED_CODEX_SANDBOX = "externalSandbox";

export function checkSandboxPolicy(
  policy: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  return policy === REQUIRED_CODEX_SANDBOX
    ? { ok: true }
    : { ok: false, reason: `unsupported nested sandbox: Codex policy ${policy} inside the lane profile` };
}
