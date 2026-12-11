// Reproducers from the fourth cross-review round of authz-mandates (Codex) under the owner's fail-closed
// principle: exact argv and grants only for vetted programs, no grant for an option that names an input
// file, and a curl/wget body is external whatever `-X` says.
import { describe, expect, test } from "bun:test";

import { matcherFor } from "./grants/match.ts";
import { decide } from "./pipeline/decide.ts";
import { grant } from "./testing/builders.ts";
import { realWorktree } from "./testing/worktree.ts";

const exact = (argv: readonly string[]) => ({ exec: { allow: [argv], deny: [] } });
const FILES = {
  ".env": "PLACEHOLDER=1\n",
  "README.md": "r\n",
  "list.txt": "README.md\n",
  "src/a.ts": "a\n",
  "tests/test_a.py": "def test(): pass\n",
};

describe("round 4: exact argv and grants only for vetted programs", () => {
  test.each(
    [
      ["eslint", "src/a.ts"],
      ["pytest", "tests/test_a.py"],
      ["mkdir", "build"],
      ["tool", "README.md"],
      ["tr", "a-z", "A-Z"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 4: `$text` (not on the vetted list) is never allowed by exact argv and never grantable", ({ argv }) => {
    const wt = realWorktree(FILES);
    expect(matcherFor(wt.action(argv))).toBeUndefined();
    const decision = wt.decide(argv, exact(argv));
    expect(decision.outcome).toBe("owner");
    expect(decision.options).not.toContain("allow_for_task");
  });

  test.each(
    [
      ["cat", "README.md"],
      ["sort", "-r", "README.md"],
      ["uniq", "-c", "README.md"],
      ["cut", "-d", ",", "-f", "1", "README.md"],
      ["echo", "-n", "hi"],
      ["printf", "%s", "hi"],
      ["true"],
      ["test", "-f", "README.md"],
      ["grep", "-n", "x", "README.md"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 4 (control): vetted `$text` is allowed by exact argv and grantable", ({ argv }) => {
    const wt = realWorktree(FILES);
    expect(matcherFor(wt.action(argv))).toBeDefined();
    expect(wt.decide(argv, exact(argv)).outcome).toBe("allow");
  });

  test("round 4: `uniq in out` (a second operand is an output file) is not allowed by exact argv", () => {
    const argv = ["uniq", "README.md", "out.txt"];
    expect(realWorktree(FILES).decide(argv, exact(argv)).outcome).toBe("owner");
  });
});

describe("round 4: an option that names an input-list file is never grantable", () => {
  test("round 4 (Codex): a grant for `file -f list.txt` cannot exist, and a stored one does not survive", () => {
    const wt = realWorktree(FILES);
    const argv = ["file", "-f", "list.txt"];
    const action = wt.action(argv);
    expect(matcherFor(action)).toBeUndefined();
    const stored = grant({ type: "exec", argv, cwd: action.cwd, digest: null });
    wt.write("list.txt", ".env\n");
    expect(decide({ action: wt.normalize(argv), mandate: wt.mandate({}, [stored]) }).outcome).toBe("owner");
  });

  test.each(
    [
      ["grep", "-f", "list.txt", "README.md"],
      ["grep", "--file=list.txt", "README.md"],
      ["grep", "--exclude-from=list.txt", "x", "README.md"],
      ["file", "-m", "magic", "README.md"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 4: `$text` is never grantable", ({ argv }) => {
    expect(matcherFor(realWorktree({ ...FILES, magic: "m\n" }).action(argv))).toBeUndefined();
  });
});

describe("round 4: a curl or wget body is external whatever -X says", () => {
  const destination = { host: "example.test", port: 443, protocol: "https" };
  const inScope = { network: { hosts: ["example.test"], methods: ["GET"] } };

  test.each(
    [
      ["curl", "-X", "GET", "-d", "x=1", "https://example.test/send"],
      ["curl", "-X", "HEAD", "--json={}", "https://example.test/send"],
      ["curl", "-sd", "x=1", "-X", "GET", "https://example.test/send"],
      ["curl", "-X", "GET", "--upload-file=a.txt", "https://example.test/send"],
      ["wget", "--post-data=x", "https://example.test/send"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 4: a network approval for `$text` is external and not grantable", ({ argv }) => {
    const wt = realWorktree(FILES);
    const request = { type: "command", command: argv, cwd: wt.root, networkApprovalContext: destination };
    const decision = wt.decide(request, inScope);
    expect(decision.outcome).toBe("owner");
    expect(decision.reasons).toContain("external");
    expect(decision.options).not.toContain("allow_for_task");
  });

  test("round 4: the same `curl -X GET -d x=1` run as a command is external", () => {
    const argv = ["curl", "-X", "GET", "-d", "x=1", "https://example.test/send"];
    expect(realWorktree(FILES).decide(argv).reasons).toContain("external");
  });
});
