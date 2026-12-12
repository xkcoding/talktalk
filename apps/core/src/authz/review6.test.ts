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
