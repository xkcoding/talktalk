// Reproducers from the sixth cross-review round of authz-mandates (Codex N1–N4), run end to end
// (normalize → decide) on a real worktree.
import { describe, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";

import { matcherFor } from "./grants/match.ts";
import { normalize } from "./normalize/normalize.ts";
import { decide } from "./pipeline/decide.ts";
import { realWorktree, type RealWorktree } from "./testing/worktree.ts";

const exact = (argv: readonly string[]) => ({ exec: { allow: [argv], deny: [] }, prefixAllowlist: [["ls"]] });
const FILES = { "README.md": "r\n" };

/** Decide `argv` in `wt` with its environment changed by `env`. */
function decideWith(wt: RealWorktree, argv: readonly string[], env: Readonly<Record<string, string>>) {
  const ctx = { ...wt.ctx, env: { ...wt.ctx.env, ...env } };
  const action = normalize({ type: "command", command: argv, cwd: wt.root }, ctx);
  return { action, decision: decide({ action, mandate: wt.mandate(exact(argv)) }) };
}

describe("round 6 N1: a vetted program is identified by its real path", () => {
  test("round 6 N1: a worktree `ls` linked to /bin/sh, first on PATH, is owner", () => {
    const wt = realWorktree(FILES);
    symlinkSync("/bin/sh", `${wt.root}/ls`);
    const argv = ["ls", "-c", "printf ROUND6_SAFE_MARKER"];
    const { action, decision } = decideWith(wt, argv, { PATH: `${wt.root}:/usr/bin:/bin` });
    expect(decision.outcome).toBe("owner");
    expect(action.ok && matcherFor(action.action)).toBe(undefined);
  });

  test("round 6 N1: an `ls` outside the worktree linked to /bin/sh is not vetted", () => {
    const wt = realWorktree(FILES);
    symlinkSync("/bin/sh", `${wt.root}/../bin/ls`);
    const argv = ["ls", "-c", "printf ROUND6_SAFE_MARKER"];
    expect(wt.decide(argv, exact(argv)).outcome).toBe("owner");
  });

  test("round 6 N1 (control): /bin/ls itself is still vetted", () => {
    const wt = realWorktree(FILES);
    expect(wt.decide(["ls", "-l"], exact(["ls", "-l"])).outcome).toBe("allow");
  });
});

/** The directory holding the worktree, its runner bin, home and tmp. */
const base = (wt: RealWorktree) => wt.root.slice(0, wt.root.lastIndexOf("/"));

describe("round 6 N2: HOME is the lane's home, and login or interactive shells are never unwrapped", () => {
  test.each([
    { name: "HOME=.", home: () => "." },
    { name: "HOME=<base>/home/../wt (the worktree)", home: (wt: RealWorktree) => `${base(wt)}/home/../wt` },
    { name: "HOME=the lane tmp", home: (wt: RealWorktree) => `${base(wt)}/tmp` },
  ])("round 6 N2: with $name, `bash -lc ls` and `ls -l` are owner", ({ home }) => {
    const wt = realWorktree(FILES);
    for (const argv of [
      ["bash", "-lc", "ls"],
      ["ls", "-l"],
    ]) {
      expect(decideWith(wt, argv, { HOME: home(wt) }).decision.outcome).toBe("owner");
    }
  });

  test.each(
    [
      ["bash", "-lc", "ls"],
      ["bash", "--login", "-c", "ls"],
      ["bash", "-i", "-c", "ls"],
      ["bash", "--rcfile", "x", "-c", "ls"],
      ["sh", "-l", "-c", "ls"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 6 N2: `$text` is not unwrapped and goes to the owner", ({ argv }) => {
    const wt = realWorktree(FILES);
    expect(wt.action(argv).interpreter).toBe(true);
    expect(wt.decide(argv, exact(argv)).outcome).toBe("owner");
  });

  test("round 6 N2 (control): `bash -c ls` with the lane's own HOME is unwrapped and allowed by the ls prefix", () => {
    const wt = realWorktree(FILES);
    expect(wt.action(["bash", "-c", "ls"]).argv).toEqual(["ls"]);
    expect(wt.decide(["bash", "-c", "ls"], exact(["ls"])).outcome).toBe("allow");
  });
});

describe("round 6 N3: credential names match whatever the case or Unicode form", () => {
  test.each([
    ".ENV",
    ".Env.Local",
    "ID_RSA",
    "KUBECONFIG",
    ".NETRC",
    "．env",
    "login.KEYCHAIN-DB",
    "Application_Default_Credentials.JSON",
    ".SSH/config",
    "GCLOUD/creds.json",
    ".PgPass",
  ])("round 6 N3: exact-allowed `cat %s` is credential, tier 3", (name) => {
    const wt = realWorktree({ [name]: "synthetic\n" });
    const decision = wt.decide(["cat", name], exact(["cat", name]));
    expect(decision).toMatchObject({ outcome: "owner", tier: 3 });
    expect(decision.reasons).toContain("credential");
  });
});

describe("round 6 N4: allowlisted variables must hold values in their strict form", () => {
  test.each([
    { name: "TZ=:<worktree>/.env", env: (wt: RealWorktree) => ({ TZ: `:${wt.root}/.env` }) },
    { name: "TZ=/etc/localtime", env: () => ({ TZ: "/etc/localtime" }) },
    { name: "TZ=../x", env: () => ({ TZ: "../x" }) },
    { name: "LC_ALL=../evil", env: () => ({ LC_ALL: "../evil" }) },
    { name: "LANG=en_US.UTF-8/../x", env: () => ({ LANG: "en_US.UTF-8/../x" }) },
    { name: "TERM=../x", env: () => ({ TERM: "../x" }) },
    { name: "PATH with a relative entry", env: () => ({ PATH: "./:/usr/bin:/bin" }) },
  ])("round 6 N4: with $name, exact-allowed `ls -l README.md` is owner", ({ env }) => {
    const wt = realWorktree({ ...FILES, ".env": "x\n" });
    const argv = ["ls", "-l", "README.md"];
    const { decision } = decideWith(wt, argv, env(wt));
    expect(decision.outcome).toBe("owner");
    expect(decision.options).not.toContain("allow_for_task");
  });

  test.each([
    { TZ: "America/New_York" },
    { TZ: "UTC" },
    { TZ: "Etc/GMT+8" },
    { LC_ALL: "C" },
    { LANG: "en_US.UTF-8", LC_CTYPE: "C.UTF-8", LC_COLLATE: "POSIX" },
    { TERM: "xterm-256color" },
    { TERM: "dumb" },
  ])("round 6 N4 (control): %o keeps `ls -l README.md` allowed", (env) => {
    const wt = realWorktree(FILES);
    expect(decideWith(wt, ["ls", "-l", "README.md"], env).decision.outcome).toBe("allow");
  });
});
