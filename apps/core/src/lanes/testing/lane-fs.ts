// A lane's file system layout for profile and sandbox tests, under a short real-path root: control
// dir, owner home with a stand-in Codex home, a git repo with this lane's and another lane's
// worktree, lane tmp and runtime dirs, and a stand-in codex binary (a shell script, never codex).
import fs from "node:fs";
import path from "node:path";

import { LANE_GITCONFIG } from "../host/env.ts";
import type { ProfileInput } from "../profile/input.ts";
import { LANE_A, LANE_B } from "./support.ts";

export interface LaneFs {
  readonly root: string;
  readonly input: ProfileInput;
  readonly repo: string;
  readonly otherWorktree: string;
  readonly otherRuntimeDir: string;
  /** Installs a stand-in codex `version` and points the configured link at it; returns the link. */
  installCodex(version: string): string;
}

const git = (cwd: string, ...args: string[]) => {
  const result = Bun.spawnSync(["/usr/bin/git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: "/usr/bin:/bin", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
};

/** `xcode-select -p` on macOS (Command Line Tools or Xcode); `/usr` where there is none. */
function developerDirectory(): string {
  if (!fs.existsSync("/usr/bin/xcode-select")) return "/usr";
  const printed = Bun.spawnSync(["/usr/bin/xcode-select", "-p"], { stdout: "pipe", stderr: "ignore" }).stdout;
  const dir = printed.toString().trim();
  return dir === "" ? "/usr" : fs.realpathSync(dir);
}

/** `withRepo` builds a real git repo with two worktrees (needed by the escalation suite). */
export function laneFs(
  root: string,
  options: { readonly withRepo?: boolean; readonly proxyPort?: number } = {},
): LaneFs {
  const p = (...parts: string[]) => path.join(root, ...parts);
  const home = p("home");
  const controlDir = p("home", "Library", "Application Support", "dev.talktalk.test");
  const repo = p("repo");
  const [wt, otherWt] = [p("wt", "chg-g1"), p("wt", "other-g1")];
  // A deep socket root may not fit a full lane ID plus /tt.sock on macOS.
  const runtimePath = (id: string) => p("lr", process.env["TT_TEST_SOCKET_ROOT"] ? id.slice(-2) : id);
  const [runtime, otherRuntime] = [runtimePath(LANE_A), runtimePath(LANE_B)];
  for (const dir of [
    controlDir,
    p("home", ".codex"),
    p("lt", "L1"),
    p("lt", "L2"),
    runtime,
    otherRuntime,
    p("bin"),
    repo,
  ])
    fs.mkdirSync(dir, { recursive: true });
  if (options.withRepo === true) {
    git(repo, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "README.md"), "fixture\n");
    git(repo, "add", "README.md");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
    git(repo, "worktree", "add", "-q", wt, "-b", "change/chg");
    git(repo, "worktree", "add", "-q", otherWt, "-b", "change/other");
  } else {
    for (const dir of [
      wt,
      otherWt,
      path.join(repo, ".git", "worktrees", "chg-g1"),
      path.join(repo, ".git", "worktrees", "other-g1"),
    ])
      fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(runtime, "gitconfig"), LANE_GITCONFIG);
  const installCodex = (version: string) => {
    const binary = p("opt", "codex", version, "codex");
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, `#!/bin/sh\necho "codex-cli ${version}"\n`, { mode: 0o755 });
    const link = p("bin", "codex");
    fs.rmSync(link, { force: true });
    fs.symlinkSync(binary, link);
    return link;
  };
  const link = installCodex("0.173.0");
  const developerDir = developerDirectory();
  const input: ProfileInput = {
    laneId: LANE_A,
    worktree: wt,
    laneTmp: p("lt", "L1"),
    gitCommonDir: path.join(repo, ".git"),
    worktreeAdminDir: path.join(repo, ".git", "worktrees", "chg-g1"),
    branch: "change/chg",
    laneRuntimeDir: runtime,
    gitConfig: path.join(runtime, "gitconfig"),
    controlDir,
    ownerHome: home,
    developerDir,
    agentKind: "codex",
    agentHome: p("home", ".codex"),
    agentRealPath: fs.realpathSync(link),
    proxyPort: options.proxyPort ?? 18431,
    ownTty: null,
    readPaths: [],
    execPaths: [],
    otherLanes: [
      {
        worktree: otherWt,
        runtimeDir: otherRuntime,
        laneTmp: p("lt", "L2"),
        adminDir: path.join(repo, ".git", "worktrees", "other-g1"),
      },
    ],
  };
  return { root, input, repo, otherWorktree: otherWt, otherRuntimeDir: otherRuntime, installCodex };
}
