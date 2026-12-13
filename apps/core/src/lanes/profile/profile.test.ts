// Profile renderer and validator (task 4.1, INV-LANE-003): S4 rule set, deterministic, fail closed.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { describeOnMacOS, tempDir } from "../testing/support.ts";
import type { ProfileInput } from "./input.ts";
import { MACH_ALLOWLIST, renderProfile } from "./render.ts";

const H = "/private/tmp/r/home";
export const INPUT: ProfileInput = {
  laneId: "lane_01JF0000000000000000000001",
  worktree: "/private/tmp/r/repo.worktrees/chg-g1",
  laneTmp: "/private/tmp/r/lt/L1",
  gitCommonDir: "/private/tmp/r/repo/.git",
  worktreeAdminDir: "/private/tmp/r/repo/.git/worktrees/chg-g1",
  branch: "change/chg",
  laneRuntimeDir: "/private/tmp/r/lr/lane_01JF0000000000000000000001",
  gitConfig: "/private/tmp/r/lr/lane_01JF0000000000000000000001/gitconfig",
  controlDir: `${H}/Library/Application Support/dev.talktalk.test`,
  ownerHome: H,
  developerDir: "/Library/Developer/CommandLineTools",
  agentKind: "codex",
  agentHome: `${H}/.codex`,
  agentRealPath: "/opt/homebrew/Caskroom/codex/0.173.0/codex-aarch64-apple-darwin",
  proxyPort: 18431,
  ownTty: null,
  readPaths: [],
  execPaths: [],
  otherLanes: [
    {
      worktree: "/private/tmp/r/repo.worktrees/other-g1",
      runtimeDir: "/private/tmp/r/lr/lane_01JF0000000000000000000002",
      laneTmp: "/private/tmp/r/lt/L2",
      adminDir: "/private/tmp/r/repo/.git/worktrees/other-g1",
    },
  ],
};
const identity = (p: string) => p;
/** Real paths for `/dev` (the live file system), the fixture's own paths as given. */
const realDevices = (p: string) => (p.startsWith("/dev") ? fs.realpathSync(p) : p);

function render(overrides: Partial<ProfileInput> = {}, realpath = identity): string {
  const result = renderProfile({ ...INPUT, ...overrides }, realpath);
  if (!result.ok) throw new Error(`${result.error.reason}: ${result.error.path ?? ""}`);
  return result.profile;
}

/** Every rule naming a `/dev/ttys*` device. */
const ttyRules = (profile: string): string[] => profile.split("\n").filter((line) => line.includes("ttys"));

describe("INV-LANE-003 lane profile rules", () => {
  test("identical inputs give byte-identical profiles", () => {
    expect(render()).toBe(render());
  });

  test("explicit denies are the last rules: control dir, other lanes, other agents' homes", () => {
    const rules = render().trimEnd().split("\n").slice(-5);
    expect(rules).toEqual([
      `(deny file-read* file-write* (subpath "${INPUT.controlDir}"))`,
      `(deny network-outbound (subpath "${INPUT.controlDir}"))`,
      `(deny file-read* file-write* (subpath "/private/tmp/r/repo.worktrees/other-g1") (subpath "/private/tmp/r/lr/lane_01JF0000000000000000000002") (subpath "/private/tmp/r/lt/L2") (subpath "/private/tmp/r/repo/.git/worktrees/other-g1"))`,
      `(deny network-outbound (literal "/private/tmp/r/lr/lane_01JF0000000000000000000002/tt.sock"))`,
      `(deny file-read* file-write* ${[".claude", ".gemini", ".omp", ".ssh", ".aws", ".config", "Library/Keychains"].map((d) => `(subpath "${H}/${d}")`).join(" ")})`,
    ]);
  });

  test("mach-lookup appears only with global-name filters, exactly the S4 allowlist of 25", () => {
    const profile = render();
    const rules = profile.split("\n").filter((line) => !line.startsWith(";"));
    expect(rules.filter((line) => line.includes("mach-lookup"))).toEqual(["(allow mach-lookup"]);
    const block = profile.slice(
      profile.indexOf("(allow mach-lookup"),
      profile.indexOf("\n)\n", profile.indexOf("(allow mach-lookup")),
    );
    const names = [...block.matchAll(/\(global-name "([^"]+)"\)/g)].map((match) => match[1]);
    expect(names).toEqual([...MACH_ALLOWLIST]);
    expect(names).toHaveLength(25);
    expect(
      block
        .split("\n")
        .slice(1)
        .every((line) => line.trim().startsWith("(global-name ")),
    ).toBe(true);
  });

  test("Codex home is usable only by the pinned binary, which only sandbox-exec and codex may exec", () => {
    const profile = render();
    const codex = INPUT.agentRealPath;
    expect(profile).toContain(
      `(deny file-read* file-write* (require-all (subpath "${H}/.codex") (require-not (process-path "${codex}"))))`,
    );
    expect(profile).toContain(
      `(deny process-exec (require-all (literal "${codex}") (require-not (process-path "/usr/bin/sandbox-exec")) (require-not (process-path "${codex}"))))`,
    );
    for (const file of ["config.toml", "hooks.json", "AGENTS.md", "requirements.toml"])
      expect(profile).toContain(`  (literal "${H}/.codex/${file}")`);
    for (const dir of ["rules", "skills", "plugins", "prompts", "agents", "hooks", "memories"])
      expect(profile).toContain(`  (subpath "${H}/.codex/${dir}")`);
    expect(profile).toContain(String.raw`(regex #"^/private/tmp/r/home/\.codex/[^/]+\.config\.toml$")`);
  });

  test("git writes are limited to objects, this admin dir and this branch's ref, lock and reflog", () => {
    const common = INPUT.gitCommonDir;
    const writes = render()
      .split("\n")
      .filter((line) => line.startsWith("(allow file-write*") && line.includes(common));
    expect(writes).toEqual([
      `(allow file-write* (subpath "${common}/objects") (subpath "${INPUT.worktreeAdminDir}"))`,
      `(allow file-write* (literal "${common}/refs/heads/change/chg") (literal "${common}/refs/heads/change/chg.lock") (literal "${common}/logs/refs/heads/change/chg"))`,
    ]);
  });

  test("INV-SEC-001 the only terminal device granted is the lane's own: another ttys device is not", () => {
    const own = "/dev/ttys004";
    expect(ttyRules(render({ ownTty: own }))).toEqual([`(allow file-read* file-write* file-ioctl (literal "${own}"))`]);
    expect(ttyRules(render({ ownTty: null }))).toEqual([]);
  });

  test("network is only this lane's tt.sock, syslog and the lane proxy port on localhost", () => {
    const outbound = render()
      .split("\n")
      .filter((line) => line.startsWith("(allow network-outbound"));
    expect(outbound).toEqual([
      `(allow network-outbound (literal "/private/var/run/syslog"))`,
      `(allow network-outbound (literal "${INPUT.laneRuntimeDir}/tt.sock"))`,
      `(allow network-outbound (remote ip "localhost:18431"))`,
    ]);
  });
});

describe("INV-LANE-003 invalid inputs fail generation", () => {
  test.each<[string, Partial<ProfileInput>, string]>([
    ["a relative worktree", { worktree: "repo.worktrees/chg-g1" }, "worktree is not absolute"],
    ["a non-canonical path", { laneTmp: "/private/tmp/r/lt/../lt/L1" }, "laneTmp is not canonical"],
    [
      "a read path covering the control directory",
      { readPaths: [`${H}/Library`] },
      "readPath covers the control directory",
    ],
    ["the owner's whole home as read path", { readPaths: [H] }, "readPath covers the control directory"],
    [
      "a worktree inside the control directory",
      { worktree: `${INPUT.controlDir}/wt` },
      "worktree is inside the control directory",
    ],
    ["a quote in a path", { laneTmp: '/private/tmp/r/lt/"x' }, "SBPL strings cannot hold"],
    ["a branch with ..", { branch: "change/../main" }, "invalid branch name"],
    ["a privileged proxy port", { proxyPort: 80 }, "invalid proxy port"],
    ["/ as a read path", { readPaths: ["/"] }, "readPath covers the control directory"],
    ["/ as the lane tmp dir", { laneTmp: "/" }, "laneTmp covers the control directory"],
    ["/ as an exec path", { execPaths: ["/"] }, "execPath covers the control directory"],
    ["/Users as an exec path", { execPaths: ["/Users"] }, "execPath covers a forbidden root (/Users)"],
    ["/private/var as a read path", { readPaths: ["/private/var"] }, "readPath covers a forbidden root (/private/var)"],
    [
      "a read path covering another lane's tmp dir",
      { readPaths: ["/private/tmp/r/lt"] },
      "readPath overlaps another lane's path",
    ],
    [
      "a read path inside another lane's worktree",
      { readPaths: ["/private/tmp/r/repo.worktrees/other-g1/src"] },
      "readPath overlaps another lane's path",
    ],
    ["/ as the owner's home", { ownerHome: "/" }, "ownerHome must not be /"],
    ["/dev as a read path", { readPaths: ["/dev"] }, "readPath is in /dev"],
    ["a terminal device as a read path", { readPaths: ["/dev/ttys003"] }, "readPath is in /dev"],
    ["/dev as the lane tmp dir", { laneTmp: "/dev" }, "laneTmp is in /dev"],
    ["a /dev subtree as an exec path", { execPaths: ["/dev/fd"] }, "execPath is in /dev"],
    ["a non-terminal device as the own terminal", { ownTty: "/dev/null" }, "ownTty is not a terminal device"],
    ["/dev/tty as the own terminal", { ownTty: "/dev/tty" }, "ownTty is not a terminal device"],
    ["a non-canonical own terminal", { ownTty: "/dev/ttys004/../ttys005" }, "ownTty is not a terminal device"],
  ])("%s", (_name, overrides, reason) => {
    const result = renderProfile({ ...INPUT, ...overrides }, identity);
    expect(result.ok ? "rendered" : result.error.reason).toContain(reason);
  });

  test("a grant of the owner's home itself fails even when the control directory lives elsewhere", () => {
    const result = renderProfile({ ...INPUT, controlDir: "/private/tmp/r/ctl", readPaths: [H] }, identity);
    expect(result.ok ? "rendered" : result.error.reason).toBe(`readPath covers a forbidden root (${H})`);
  });

  test("a path that differs from its real path fails, naming the path", () => {
    const root = tempDir("profile");
    const real = path.join(root, "real");
    fs.mkdirSync(real);
    fs.symlinkSync(real, path.join(root, "link"));
    const link = path.join(root, "link");
    const result = renderProfile({ ...INPUT, laneTmp: link }, (p) => (p === link ? fs.realpathSync(p) : p));
    expect(result).toEqual({
      ok: false,
      error: { reason: `laneTmp is not a real path (resolves to ${real})`, path: link },
    });
  });
});

// /tmp is a symlink to /private/tmp only on macOS (on Linux it is a real directory), so this real
// file-system check runs where the requirement applies; Linux reports it skipped, not passed.
describeOnMacOS("INV-LANE-003 invalid inputs fail generation on macOS", () => {
  test("/tmp instead of /private/tmp fails on macOS", () => {
    const result = renderProfile({ ...INPUT, laneTmp: "/tmp" }, (p) => (p === "/tmp" ? fs.realpathSync(p) : p));
    expect(result.ok ? "rendered" : result.error.path).toBe("/tmp");
  });

  test("INV-SEC-001 /dev and every device under it fail as grants with real paths too", () => {
    for (const overrides of [{ readPaths: ["/dev"] }, { readPaths: ["/dev/fd"] }, { laneTmp: "/dev" }]) {
      const result = renderProfile({ ...INPUT, ...overrides }, realDevices);
      expect(result.ok ? "rendered" : result.error.reason).toMatch(/ is in \/dev$/);
    }
  });
});
