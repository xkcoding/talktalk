// Reproducers from the fifth cross-review round of authz-mandates (Codex F5, F7): the decision covers
// the effective environment of the command and the executable a bare name resolves to.
import { describe, expect, test } from "bun:test";

import { matcherFor } from "./grants/match.ts";
import { normalize } from "./normalize/normalize.ts";
import { decide } from "./pipeline/decide.ts";
import { grant, tid } from "./testing/builders.ts";
import { realWorktree } from "./testing/worktree.ts";

const exact = (argv: readonly string[]) => ({ exec: { allow: [argv], deny: [] } });
const FILES = { "README.md": "r\n", "a.js": "1\n" };

describe("round 5 F5: a variable outside the environment allowlist sends the action to the owner", () => {
  test.each([
    { name: "GREP_OPTIONS", env: { GREP_OPTIONS: "-f /dev/stdin" }, argv: ["grep", "-e", "ROUND5_NEVER", "README.md"] },
    { name: "MAGIC", env: { MAGIC: "/dev/stdin" }, argv: ["file", "-b", "README.md"] },
    { name: "POSIXLY_CORRECT", env: { POSIXLY_CORRECT: "1" }, argv: ["cat", "README.md"] },
    { name: "LS_COLORS", env: { LS_COLORS: "di=1" }, argv: ["ls", "-la"] },
    { name: "NODE_OPTIONS", env: { NODE_OPTIONS: "--require ./a.js" }, argv: ["node", "a.js"] },
  ])("round 5 F5: with $name set, `$argv` is owner, not exact-allowed and not grantable", ({ env, argv }) => {
    const wt = realWorktree(FILES, env);
    const decision = wt.decide(argv, { ...exact(argv), prefixAllowlist: [["ls"]] });
    expect(decision.outcome).toBe("owner");
    expect(decision.reasons).toContain("scope");
    expect(decision.options).not.toContain("allow_for_task");
  });

  test("round 5 F5: a grant made in a clean environment does not allow the command once GREP_OPTIONS is set", () => {
    const argv = ["grep", "-e", "x", "README.md"];
    const clean = realWorktree(FILES);
    const matcher = matcherFor(clean.action(argv));
    if (matcher?.type !== "exec") throw new Error("grantable in a clean environment");
    const dirty = realWorktree(FILES, { GREP_OPTIONS: "-f /dev/stdin" });
    const stored = grant({ ...matcher, cwd: dirty.root });
    expect(decide({ action: dirty.normalize(argv), mandate: dirty.mandate({}, [stored]) }).outcome).toBe("owner");
  });

  test("round 5 F5: HOME inside the worktree (file reads $HOME/.magic) sends the action to the owner", () => {
    const wt = realWorktree(FILES);
    const argv = ["file", "-b", "README.md"];
    const ctx = { ...wt.ctx, env: { ...wt.ctx.env, HOME: wt.root } };
    const action = normalize({ type: "command", command: argv, cwd: wt.root }, ctx);
    expect(decide({ action, mandate: wt.mandate(exact(argv)) }).outcome).toBe("owner");
  });

  test("round 5 F5 (control): locale variables and the mandate's own credential variable are allowed", () => {
    const argv = ["cat", "README.md"];
    const wt = realWorktree(FILES, { LANG: "en_US.UTF-8", LC_ALL: "C", API_TOKEN: "synthetic" });
    const secrets = [{ credentialId: tid("cred", 1), envName: "API_TOKEN" }];
    expect(wt.decide(argv, { ...exact(argv), secrets }).outcome).toBe("allow");
  });
});

describe("round 5 F7: a bare program name is resolved through PATH", () => {
  test("round 5 F7: a worktree `ls` found through PATH=./:… is owner, not prefix- or exact-allowed", () => {
    const wt = realWorktree(FILES, { PATH: "./:/usr/bin:/bin" });
    wt.write("ls", "#!/bin/sh\necho pwned\n", true);
    const action = wt.action(["ls"]);
    expect(action.interpreter).toBe(true);
    expect(wt.decide(["ls"], { ...exact(["ls"]), prefixAllowlist: [["ls"]] }).outcome).toBe("owner");
  });

  test("round 5 F7: a program PATH does not resolve, or resolves outside /bin and /usr/bin, is not vetted", () => {
    const noPath = realWorktree(FILES, { PATH: "" });
    expect(noPath.decide(["cat", "README.md"], exact(["cat", "README.md"])).outcome).toBe("owner");
    // The default lane PATH starts with a runner directory beside the worktree: a `cat` there shadows /bin.
    const shadowed = realWorktree(FILES);
    shadowed.write("../bin/cat", "#!/bin/sh\n", true);
    expect(shadowed.decide(["cat", "README.md"], exact(["cat", "README.md"])).outcome).toBe("owner");
  });

  test("round 5 F7: a runner found in the worktree through PATH has no digest", () => {
    const wt = realWorktree(FILES, { PATH: "./:/usr/bin:/bin" });
    wt.write("node", "#!/bin/sh\n", true);
    expect(wt.action(["node", "a.js"]).contentDigest).toBeNull();
  });

  test.each(
    [
      ["ls", "-la"],
      ["cat", "README.md"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 5 F7 (control): `$text` resolving to /bin or /usr/bin is still allowed", ({ argv }) => {
    expect(realWorktree(FILES).decide(argv, exact(argv)).outcome).toBe("allow");
  });
});
