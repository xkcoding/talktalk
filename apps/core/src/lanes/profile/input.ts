// Inputs of the lane profile (design D5) and their validation (INV-LANE-003): every path absolute
// and equal to its real path (SBPL matches real paths only: /tmp is /private/tmp, Homebrew paths
// are symlinks), no SBPL-unsafe characters, no granted path inside or covering the control
// directory. Any input that does not validate stops the lane start; nothing is relaxed.
import path from "node:path";

interface OtherLane {
  readonly worktree: string;
  readonly runtimeDir: string;
  readonly laneTmp: string;
  readonly adminDir: string;
}

export interface ProfileInput {
  readonly laneId: string;
  readonly worktree: string;
  readonly laneTmp: string;
  readonly gitCommonDir: string;
  /** `<common dir>/worktrees/<name>` of this lane's worktree. */
  readonly worktreeAdminDir: string;
  readonly branch: string;
  /** `<laneRuntime>/<laneId>`: holds this lane's `tt.sock` (and its git config). */
  readonly laneRuntimeDir: string;
  readonly gitConfig: string;
  readonly controlDir: string;
  readonly ownerHome: string;
  /** Developer directory (`xcode-select -p`), read + exec. */
  readonly developerDir: string;
  /** The agent kind; `codex` adds the Codex-home rules. */
  readonly agentKind: "codex";
  /** `CODEX_HOME`. */
  readonly agentHome: string;
  /** Contract only. Deny skill discovery roots and manifests even to the pinned process. */
  readonly denyCodexSkills?: boolean;
  /** Contract only. Keep zsh startup files out of non-login probes. */
  readonly denyZshEnv?: boolean;
  /** Real path of the agent executable, pinned at lane start. */
  readonly agentRealPath: string;
  readonly proxyPort: number;
  /**
   * Real path of the lane's own controlling terminal (`/dev/ttys<N>`), resolved by the lane host at
   * launch (`controllingTty`); `null` when it has none. No other terminal device is granted.
   */
  readonly ownTty: string | null;
  /** Mandate read paths (read only). */
  readonly readPaths: readonly string[];
  /** Extra read + exec paths (the `tt` shim dir and the binary it links to). */
  readonly execPaths: readonly string[];
  readonly otherLanes: readonly OtherLane[];
}

export type ProfileError = { readonly reason: string; readonly path?: string };

const SBPL_SAFE = /^[^"\\\n\r\0]+$/;
const BRANCH = /^[A-Za-z0-9._/-]+$/;
const LANE_ID = /^lane_[0-9A-HJKMNP-TV-Z]{26}$/;
/** A pseudo-terminal device: the only kind the profile grants (one, the lane's own). */
const OWN_TTY = /^\/dev\/ttys[0-9]+$/;

/** True when `child` is `parent` or below it; every absolute path is inside `/`. */
const inside = (child: string, parent: string): boolean =>
  parent === "/" ? child.startsWith("/") : child === parent || child.startsWith(`${parent}/`);

/**
 * Roots no grant may equal or contain (besides the control directory and the owner's home): the
 * file system root, every user's home, other volumes, and the shared system temp and var trees.
 */
const FORBIDDEN_ROOTS = [
  "/",
  "/Users",
  "/Volumes",
  "/System/Volumes/Data",
  "/private",
  "/private/tmp",
  "/private/var",
  "/private/var/folders",
] as const;

/**
 * Devices: no grant may be `/dev` or anything under it. The profile names the devices a lane may use
 * itself (the lane's own terminal among them); a grant there would reopen every terminal of the owner.
 */
const DEVICES = "/dev";

/** Every path the profile names, with the label used in errors. */
function namedPaths(input: ProfileInput): [string, string][] {
  return [
    ["worktree", input.worktree],
    ["laneTmp", input.laneTmp],
    ["gitCommonDir", input.gitCommonDir],
    ["worktreeAdminDir", input.worktreeAdminDir],
    ["laneRuntimeDir", input.laneRuntimeDir],
    ["gitConfig", input.gitConfig],
    ["controlDir", input.controlDir],
    ["ownerHome", input.ownerHome],
    ["developerDir", input.developerDir],
    ["agentHome", input.agentHome],
    ["agentRealPath", input.agentRealPath],
    ...(input.ownTty === null ? [] : [["ownTty", input.ownTty] satisfies [string, string]]),
    ...input.readPaths.map((p): [string, string] => ["readPath", p]),
    ...input.execPaths.map((p): [string, string] => ["execPath", p]),
    ...input.otherLanes.flatMap((lane): [string, string][] => [
      ["otherLane.worktree", lane.worktree],
      ["otherLane.runtimeDir", lane.runtimeDir],
      ["otherLane.laneTmp", lane.laneTmp],
      ["otherLane.adminDir", lane.adminDir],
    ]),
  ];
}

/** Paths the profile grants (read or write); none may be inside or cover the control directory. */
function grantedPaths(input: ProfileInput): [string, string][] {
  return [
    ["worktree", input.worktree],
    ["laneTmp", input.laneTmp],
    ["gitCommonDir", input.gitCommonDir],
    ["worktreeAdminDir", input.worktreeAdminDir],
    ["laneRuntimeDir", input.laneRuntimeDir],
    ["gitConfig", input.gitConfig],
    ["developerDir", input.developerDir],
    ["agentHome", input.agentHome],
    ["agentRealPath", path.dirname(input.agentRealPath)],
    ...input.readPaths.map((p): [string, string] => ["readPath", p]),
    ...input.execPaths.map((p): [string, string] => ["execPath", p]),
  ];
}

/**
 * A grant inside any of another lane's paths, or covering its worktree, runtime or tmp dir. The git
 * common dir is shared by design: it holds every lane's admin dir, which the profile denies last.
 */
function overlapsOtherLane(input: ProfileInput, label: string, p: string): boolean {
  return input.otherLanes.some((lane) => {
    const own = [lane.worktree, lane.runtimeDir, lane.laneTmp, lane.adminDir];
    if (own.some((other) => inside(p, other))) return true;
    return label !== "gitCommonDir" && [lane.worktree, lane.runtimeDir, lane.laneTmp].some((other) => inside(other, p));
  });
}

/** `undefined` when the input is valid; else the first problem, naming the path. */
export function validateProfileInput(input: ProfileInput, realpath: (p: string) => string): ProfileError | undefined {
  if (!LANE_ID.test(input.laneId)) return { reason: "invalid lane id" };
  if (
    !BRANCH.test(input.branch) ||
    input.branch.split("/").some((part) => part === "" || part === ".." || part === ".")
  )
    return { reason: "invalid branch name" };
  if (!Number.isSafeInteger(input.proxyPort) || input.proxyPort < 1024 || input.proxyPort > 65_535)
    return { reason: "invalid proxy port" };
  if (input.ownTty !== null && !OWN_TTY.test(input.ownTty))
    return { reason: "ownTty is not a terminal device", path: input.ownTty };
  for (const [label, p] of namedPaths(input)) {
    if (!path.isAbsolute(p)) return { reason: `${label} is not absolute`, path: p };
    if (!SBPL_SAFE.test(p)) return { reason: `${label} contains a character SBPL strings cannot hold`, path: p };
    if (path.normalize(p) !== p || (p.endsWith("/") && p !== "/"))
      return { reason: `${label} is not canonical`, path: p };
    let real: string;
    try {
      real = realpath(p);
    } catch {
      return { reason: `${label} does not exist`, path: p };
    }
    if (real !== p) return { reason: `${label} is not a real path (resolves to ${real})`, path: p };
  }
  for (const [label, p] of [
    ["ownerHome", input.ownerHome],
    ["controlDir", input.controlDir],
  ] as const)
    if (p === "/") return { reason: `${label} must not be /`, path: p };
  if (inside(input.worktree, input.controlDir))
    return { reason: "worktree is inside the control directory", path: input.worktree };
  const forbidden = [...FORBIDDEN_ROOTS, input.ownerHome];
  for (const [label, p] of grantedPaths(input)) {
    if (inside(input.controlDir, p)) return { reason: `${label} covers the control directory`, path: p };
    if (inside(p, input.controlDir)) return { reason: `${label} is inside the control directory`, path: p };
    if (inside(p, DEVICES)) return { reason: `${label} is in /dev`, path: p };
    const root = forbidden.find((entry) => inside(entry, p));
    if (root !== undefined) return { reason: `${label} covers a forbidden root (${root})`, path: p };
    if (overlapsOtherLane(input, label, p)) return { reason: `${label} overlaps another lane's path`, path: p };
  }
  if (!inside(input.worktreeAdminDir, input.gitCommonDir))
    return { reason: "worktreeAdminDir is not in the git common dir", path: input.worktreeAdminDir };
  return undefined;
}
