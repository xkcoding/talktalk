// Follow-ups to the third cross-review round (owner decision 2026-12-11): build tools run repository
// code, and a recursive or directory content read is never grantable or allowed by exact argv.
import { describe, expect, test } from "bun:test";

import { matcherFor } from "./grants/match.ts";
import { realWorktree } from "./testing/worktree.ts";

const exact = (argv: readonly string[]) => ({ exec: { allow: [argv], deny: [] } });
const FILES = {
  ".env": "PLACEHOLDER=1\n",
  "README.md": "r\n",
  "src/a.ts": "a\n",
  "docs/b.md": "b\n",
  "a.txt": "a\n",
  "b.txt": "b\n",
};

describe("follow-up: build tools run build scripts and macros", () => {
  test.each(
    [
      ["cargo", "build"],
      ["cargo", "test"],
      ["cargo", "check"],
      ["cargo", "clippy"],
      ["go", "build", "./..."],
      ["go", "test", "./..."],
      ["go", "generate"],
      ["swift", "build"],
      ["gradle", "build"],
      ["mvn", "package"],
      ["xcodebuild", "-scheme", "App"],
      ["cmake", "--build", "build"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("follow-up: `$text` is an interpreter without a digest, never allowed by exact argv", ({ argv }) => {
    const wt = realWorktree(FILES);
    expect(wt.action(argv)).toMatchObject({ interpreter: true, contentDigest: null });
    expect(wt.decide(argv, exact(argv)).outcome).toBe("owner");
  });
});

describe("follow-up: recursive or directory content reads are never grantable", () => {
  test.each(
    [
      ["grep", "-r", "x", "."],
      ["grep", "-R", "x", "src"],
      ["grep", "-rn", "x"],
      ["grep", "x", "src"],
      ["diff", "-r", "a.txt", "b.txt"],
      ["diff", "src", "docs"],
      ["rg", "x"],
      ["tar", "cf", "out.tar", "src"],
      ["zip", "--recursive", "out.zip", "src"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("follow-up: `$text` offers no Allow for task and is not allowed by exact argv", ({ argv }) => {
    const wt = realWorktree(FILES);
    const action = wt.action(argv);
    expect(action.recursiveRead).toBe(true);
    expect(matcherFor(action)).toBeUndefined();
    const decision = wt.decide(argv, exact(argv));
    expect(decision.outcome).toBe("owner");
    expect(decision.options).not.toContain("allow_for_task");
    expect(decision.grantPreview).toBeUndefined();
  });

  test.each(
    [
      ["ls", "-R", "src"],
      ["sort", "-r", "README.md"],
      ["grep", "-n", "x", "README.md"],
      ["wc", "-l", "README.md"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("follow-up (control): vetted `$text` reads no content below a directory and stays grantable", ({ argv }) => {
    const wt = realWorktree(FILES);
    const action = wt.action(argv);
    expect(action.recursiveRead).toBe(false);
    expect(matcherFor(action)).toBeDefined();
  });
});

test("follow-up (control): `find . -name x` reads only names (round 4: not vetted, so still not grantable)", () => {
  const action = realWorktree(FILES).action(["find", ".", "-name", "x"]);
  expect(action.recursiveRead).toBe(false);
  expect(matcherFor(action)).toBeUndefined();
});
