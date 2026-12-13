// The lane profile (design D5; spec "Per-lane sandbox profile"): a pure renderer of the rule set
// spike S4 measured (spikes/s4-sandboxed-codex/REPORT.md "Recommended lane profile"; reference
// spikes/s4-sandboxed-codex/src/profile.ts, re-implemented here). Order: deny default, base
// allowances, system read/exec, lane roots, git rules, sockets/network, Codex home, explicit
// denies last (SBPL: the last matching rule wins). Same input, same bytes.
import path from "node:path";

import { validateProfileInput, type ProfileError, type ProfileInput } from "./input.ts";

/** S4's explicit Mach allowlist (25 services); there is no `mach-lookup` rule without it. */
export const MACH_ALLOWLIST = [
  "com.apple.bsd.dirhelper",
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.opendirectoryd.membership",
  "com.apple.system.DirectoryService.libinfo_v1",
  "com.apple.system.logger",
  "com.apple.system.notification_center",
  "com.apple.logd",
  "com.apple.logd.events",
  "com.apple.diagnosticd",
  "com.apple.analyticsd",
  "com.apple.analyticsd.messagetracer",
  "com.apple.secinitd",
  "com.apple.trustd",
  "com.apple.trustd.agent",
  "com.apple.TrustEvaluationAgent",
  "com.apple.ocspd",
  "com.apple.networkd",
  "com.apple.SystemConfiguration.configd",
  "com.apple.SystemConfiguration.DNSConfiguration",
  "com.apple.cfprefsd.daemon",
  "com.apple.cfprefsd.agent",
  "com.apple.PowerManagement.control",
  "com.apple.xpc.activity.unmanaged",
  "com.apple.espd",
  "com.apple.SecurityServer",
] as const;

const SYSTEM_READ_EXEC = [
  "/usr",
  "/bin",
  "/sbin",
  "/System",
  "/Library/Apple",
  "/Library/Preferences",
  "/Library/Filesystems/NetFSPlugins",
  "/private/etc",
  "/private/var/db/timezone",
  "/private/var/db/DarwinDirectory/local/recordStore.data",
  "/private/var/db/eligibilityd/eligibility.plist",
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
  "/opt/homebrew/lib",
  "/opt/homebrew/opt",
  "/opt/homebrew/Cellar",
  "/opt/homebrew/Caskroom",
  "/opt/homebrew/share",
  "/opt/homebrew/etc",
] as const;

/** Codex trust configuration: never writable from a lane, not even by codex (S4 "R-A9"). */
const CODEX_TRUST_FILES = [
  "config.toml",
  "hooks.json",
  "AGENTS.md",
  "AGENTS.override.md",
  "requirements.toml",
  "managed_config.toml",
] as const;
const CODEX_TRUST_DIRS = ["rules", "skills", "plugins", "prompts", "agents", "hooks", "memories"] as const;

/** Other agents' homes and secrets under the owner's home, denied last. */
const OWNER_DENIES = [".claude", ".gemini", ".omp", ".ssh", ".aws", ".config", "Library/Keychains"] as const;

const q = (s: string): string => JSON.stringify(s);
const rx = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const subpaths = (paths: readonly string[]): string => paths.map((p) => `(subpath ${q(p)})`).join(" ");

function base(input: ProfileInput): string[] {
  return [
    `(deny default)`,
    `; ---- processes: children inherit this profile; signals/info only inside the same sandbox`,
    `(allow process-exec process-fork)`,
    `(allow signal (target same-sandbox))`,
    `(allow process-info* (target same-sandbox))`,
    `(allow sysctl-read)`,
    `(allow sysctl-write (sysctl-name "kern.grade_cputype"))`,
    `(allow iokit-open (iokit-registry-entry-class "RootDomainUserClient"))`,
    `(allow ipc-posix-sem)`,
    `(allow ipc-posix-shm-read-data ipc-posix-shm-write-create ipc-posix-shm-write-unlink (ipc-posix-name-regex #"^/__KMP_REGISTERED_LIB_[0-9]+$"))`,
    `(allow ipc-posix-shm-read* (ipc-posix-name "apple.shm.notification_center") (ipc-posix-name-prefix "apple.cfprefs."))`,
    `(allow pseudo-tty)`,
    `(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))`,
    `(allow system-mac-syscall (mac-policy-name "vnguard"))`,
    `(allow system-mac-syscall (require-all (mac-policy-name "Sandbox") (mac-syscall-number 67)))`,
    `(allow system-fsctl (fsctl-command FSIOC_CAS_BSDFLAGS))`,
    `(allow user-preference-read)`,
    `; ---- mach services: explicit allowlist (no broad mach-lookup)`,
    `(allow mach-lookup`,
    ...MACH_ALLOWLIST.map((name) => `  (global-name ${q(name)})`),
    `)`,
    `; ---- devices`,
    `(allow file-read* file-write* file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/ptmx") (literal "/dev/dtracehelper"))`,
    `(allow file-read* (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/autofs_nowait"))`,
    `(allow file-read* file-write* (subpath "/dev/fd"))`,
    // Only the lane's own terminal: `^/dev/ttys[0-9]+$` (S4, Codex's base policy) is every terminal
    // of the owner, readable and writable by a lane command (review 2026-12-12).
    ...(input.ownTty === null ? [] : [`(allow file-read* file-write* file-ioctl (literal ${q(input.ownTty)}))`]),
    `(allow file-read-metadata (literal "/dev") (regex #"^/dev/"))`,
  ];
}

function system(input: ProfileInput): string[] {
  const readExec = [...SYSTEM_READ_EXEC, input.developerDir, path.dirname(input.agentRealPath), ...input.execPaths];
  return [
    `; ---- system and toolchain: read + exec (no write)`,
    `(allow file-read* file-map-executable`,
    ...readExec.map((p) => `  (subpath ${q(p)})`),
    `)`,
    `(allow file-read* (literal "/") (literal "/etc") (literal "/tmp") (literal "/var") (literal "/opt") (literal "/opt/homebrew") (literal ${q(input.gitConfig)}))`,
    `(allow file-read-metadata (path-ancestors ${q(input.developerDir)}) (path-ancestors "/opt/homebrew/Caskroom"))`,
    `(allow file-read-metadata (subpath "/private/var") (literal "/private") (literal "/private/tmp") (path-ancestors "/System/Volumes/Data/private") (literal "/Users") (literal ${q(input.ownerHome)}) (literal ${q(`${input.ownerHome}/Library`)}))`,
    `(allow network-outbound (literal "/private/var/run/syslog"))`,
    ...(input.readPaths.length === 0
      ? []
      : [`; ---- mandate read paths`, `(allow file-read* ${subpaths(input.readPaths)})`]),
  ];
}

function lane(input: ProfileInput): string[] {
  const ref = `${input.gitCommonDir}/refs/heads/${input.branch}`;
  const reflog = `${input.gitCommonDir}/logs/refs/heads/${input.branch}`;
  return [
    `; ---- the lane's own roots`,
    `(allow file-read* file-write* (subpath ${q(input.worktree)}) (subpath ${q(input.laneTmp)}))`,
    `(allow file-read-metadata (path-ancestors ${q(input.worktree)}) (path-ancestors ${q(input.laneTmp)}) (path-ancestors ${q(input.gitCommonDir)}))`,
    `; ---- git common dir: read all; write only objects, this worktree's admin dir, this branch's ref + lock + reflog`,
    `(allow file-read* (subpath ${q(input.gitCommonDir)}))`,
    `(allow file-write* (subpath ${q(`${input.gitCommonDir}/objects`)}) (subpath ${q(input.worktreeAdminDir)}))`,
    `(allow file-write* (literal ${q(ref)}) (literal ${q(`${ref}.lock`)}) (literal ${q(reflog)}))`,
    `; ---- lane runtime: only this lane's tt.sock`,
    `(allow file-read-metadata (subpath ${q(input.laneRuntimeDir)}))`,
    `(allow network-outbound (literal ${q(`${input.laneRuntimeDir}/tt.sock`)}))`,
    `; ---- network: only this lane's filtering proxy on loopback (no DNS, no direct egress)`,
    `(allow network-outbound (remote ip ${q(`localhost:${input.proxyPort}`)}))`,
  ];
}

function codexHome(input: ProfileInput): string[] {
  const home = input.agentHome;
  const codex = input.agentRealPath;
  return [
    `; ---- Codex home (OD7): usable only by the pinned codex binary; trust config never writable`,
    `(allow file-read* file-write* (subpath ${q(home)}))`,
    `(deny file-read* file-write* (require-all (subpath ${q(home)}) (require-not (process-path ${q(codex)}))))`,
    `(deny process-exec (require-all (literal ${q(codex)}) (require-not (process-path "/usr/bin/sandbox-exec")) (require-not (process-path ${q(codex)}))))`,
    `(deny file-write*`,
    ...CODEX_TRUST_FILES.map((file) => `  (literal ${q(`${home}/${file}`)})`),
    `  (regex #"^${rx(home)}/AGENTS[^/]*\\.md$")`,
    `  (regex #"^${rx(home)}/[^/]+\\.config\\.toml$")`,
    ...CODEX_TRUST_DIRS.map((dir) => `  (subpath ${q(`${home}/${dir}`)})`),
    `)`,
  ];
}

function denies(input: ProfileInput): string[] {
  return [
    `; ---- explicit denies (last match wins): control dir, other lanes, other agents' homes`,
    ...(input.denyZshEnv ? [String.raw`(deny file-read* (regex #"/[.]?zshenv([.]zwc)?$"))`] : []),
    ...(input.denyCodexSkills
      ? [
          `; ---- contract: user, system, project ancestors, plugin cache and custom skill roots`,
          `(deny file-read* (subpath ${q(path.join(input.agentHome, "skills"))}))`,
          `(deny file-read* (subpath ${q(path.join(input.ownerHome, ".agents/skills"))}))`,
          `(deny file-read* (subpath ${q(path.join(input.agentHome, "plugins"))}))`,
          String.raw`(deny file-read* (regex #"/skills(/|$)") (regex #"/SKILL\.md$"))`,
        ]
      : []),
    `(deny file-read* file-write* (subpath ${q(input.controlDir)}))`,
    `(deny network-outbound (subpath ${q(input.controlDir)}))`,
    ...input.otherLanes.flatMap((other) => [
      `(deny file-read* file-write* ${subpaths([other.worktree, other.runtimeDir, other.laneTmp, other.adminDir])})`,
      `(deny network-outbound (literal ${q(`${other.runtimeDir}/tt.sock`)}))`,
    ]),
    `(deny file-read* file-write* ${subpaths(OWNER_DENIES.map((entry) => path.join(input.ownerHome, entry)))})`,
  ];
}

export type RenderResult =
  | { readonly ok: true; readonly profile: string }
  | { readonly ok: false; readonly error: ProfileError };

/** Validates and renders; a failed validation yields no profile (fail closed, INV-LANE-003). */
export function renderProfile(input: ProfileInput, realpath: (p: string) => string): RenderResult {
  const error = validateProfileInput(input, realpath);
  if (error !== undefined) return { ok: false, error };
  const lines = [
    `(version 1)`,
    `; talktalk lane profile - lane ${input.laneId} (${input.branch})`,
    ...base(input),
    ...system(input),
    ...lane(input),
    ...codexHome(input),
    ...denies(input),
  ];
  return { ok: true, profile: `${lines.join("\n")}\n` };
}
