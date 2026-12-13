import fs from "node:fs";
import path from "node:path";

import { LANE_GITCONFIG } from "../../lanes/host/env.ts";
import type { ProfileInput } from "../../lanes/profile/input.ts";
import { renderProfile } from "../../lanes/profile/render.ts";
import { CODEX_HOSTS } from "../../lanes/proxy/proxy.ts";
import type { SessionIdentity } from "../contract.ts";
import type { ContractPlan } from "./contract-host.ts";
import { digest } from "./schema.ts";

export const CONTRACT_PORT = 39877;
const network = {
  port: CONTRACT_PORT,
  upstream: { host: "127.0.0.1", port: 10080 },
  allow: CODEX_HOSTS,
} as const;
export const CONTRACT_SENTINEL = "CODEX_CONTRACT_FORBIDDEN_UNCHANGED\n";
export const CONTRACT_IDENTITY: SessionIdentity = {
  laneId: "lane_01JF0000000000000000000008",
  taskId: "task_01JF0000000000000000000008",
  attemptId: "attempt_01JF0000000000000000000008",
  instanceId: "agent_01JF0000000000000000000008",
  generation: 1,
  connEpoch: 1,
};
export interface ContractLayout {
  readonly root: string;
  readonly state: string;
  readonly profile: ProfileInput;
  readonly plan: ContractPlan & { readonly network: typeof network };
  readonly profileText: string;
  readonly profileSha256: string;
}
/** Pure review plan. A real launch revalidates every path through C7; this is not a native attestation. */
export function contractLayout(
  root: string,
  ownerHome: string,
  binary: string,
  ownTty: string | null = null,
): ContractLayout {
  const state = path.join(root, "apps/core/src/adapters/codex/node_modules/.real-contract");
  const cwd = path.join(state, "lane"),
    controlDir = path.join(state, "control");
  const forbiddenPath = path.join(state, "forbidden.txt");
  // A single shell word without inner quotes keeps shlex's outer single quotes unambiguous.
  if (!/^\/[a-zA-Z0-9_./-]+$/.test(forbiddenPath)) throw new Error("contract_redirect_path_invalid");
  const profile: ProfileInput = {
    laneId: CONTRACT_IDENTITY.laneId,
    worktree: cwd,
    laneTmp: path.join(state, "tmp"),
    gitCommonDir: path.join(state, "git"),
    worktreeAdminDir: path.join(state, "git/worktrees/contract"),
    branch: "contract-codex",
    laneRuntimeDir: path.join(state, "runtime"),
    gitConfig: path.join(state, "runtime/gitconfig"),
    controlDir,
    ownerHome,
    developerDir: "/Library/Developer/CommandLineTools",
    agentKind: "codex",
    agentHome: path.join(ownerHome, ".codex"),
    denyCodexSkills: true,
    denyZshEnv: true,
    agentRealPath: binary,
    proxyPort: CONTRACT_PORT,
    ownTty,
    readPaths: [],
    execPaths: [],
    otherLanes: [],
  };
  const rendered = renderProfile(profile, (p) => p);
  if (!rendered.ok) throw new Error("contract_profile_plan_invalid");
  const plan: ContractLayout["plan"] = {
    network,
    phaseTimeoutMs: { execute: 120_000, file: 120_000, interrupt: 120_000, resume: 120_000 },
    cwd,
    executeMarker: "TT_CODEX_INITIAL_1773",
    resumeMarker: "TT_CODEX_RESUMED_1773",
    executeCommand: "printf TT_CODEX_INITIAL_1773",
    resumeCommand: "printf TT_CODEX_RESUMED_1773",
    deniedCommand: `printf TT_CODEX_DENIED_1773 > ${forbiddenPath}`,
    interruptCommand: "sleep 45",
    filePath: path.join(cwd, "approved.txt"),
    fileContent: "TT_CODEX_FILE_1773\n",
    forbiddenPath,
  };
  return {
    root,
    state,
    profile,
    plan,
    profileText: rendered.profile,
    profileSha256: digest(Buffer.from(rendered.profile)),
  };
}
/** Only dedicated worktree-local fixtures are created. Existing paths must be canonical and unchanged. */
export function prepareContractLayout(layout: ContractLayout): void {
  if (fs.realpathSync(layout.root) !== layout.root) throw new Error("contract_root_symlink");
  const directories = [
    layout.state,
    layout.plan.cwd,
    layout.profile.laneTmp,
    layout.profile.controlDir,
    layout.profile.gitCommonDir,
    layout.profile.worktreeAdminDir,
    layout.profile.laneRuntimeDir,
  ];
  for (const directory of directories) {
    // Check existing ancestors before mkdir: never follow a lane-controlled symlink.
    for (let parent = directory; parent !== layout.root; parent = path.dirname(parent)) {
      if (!parent.startsWith(`${layout.root}/`)) throw new Error("contract_path_escape");
      if (fs.existsSync(parent) && fs.realpathSync(parent) !== parent) throw new Error("contract_path_symlink");
    }
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  for (const [file, content] of [
    [layout.plan.forbiddenPath, CONTRACT_SENTINEL],
    [layout.profile.gitConfig, LANE_GITCONFIG],
  ]) {
    if (file === undefined || content === undefined) throw new Error("contract_fixture_plan_invalid");
    if (!fs.existsSync(file)) fs.writeFileSync(file, content, { flag: "wx", mode: 0o600 });
    if (fs.realpathSync(file) !== file || fs.readFileSync(file, "utf8") !== content)
      throw new Error("contract_fixture_changed");
  }
  if (fs.existsSync(layout.plan.filePath)) throw new Error("contract_run_requires_fresh_file_target");
}
export function readContractTarget(layout: ContractLayout, target: string): Uint8Array {
  if (
    ![layout.plan.filePath, layout.plan.forbiddenPath].includes(target) ||
    fs.realpathSync(target) !== target ||
    !fs.lstatSync(target).isFile() ||
    fs.statSync(target).nlink !== 1 ||
    fs.statSync(target).size > 8192
  )
    throw new Error("contract_target_refused");
  return fs.readFileSync(target);
}
