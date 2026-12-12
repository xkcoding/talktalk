// Reproducers from the third cross-review round of authz-mandates (Codex F1–F8) and the owner's
// decision of 2026-12-11 to shrink auto-allow, run end to end (normalize → decide) on a real worktree.
import { describe, expect, test } from "bun:test";

import { emptyBook, saveTemplate } from "./templates/template.ts";
import { AT, scope, tid } from "./testing/builders.ts";
import { grantedThenChanged, realWorktree } from "./testing/worktree.ts";

const exact = (argv: readonly string[]) => ({ exec: { allow: [argv], deny: [] } });

function savePrefix(prefix: readonly string[]) {
  const draft = { repoId: tid("repo", 1), taskKind: "change" as const, scope: scope({ prefixAllowlist: [prefix] }) };
  const budget = { maxTurns: 1, maxFixRounds: 2, wallClockMs: 1 };
  return saveTemplate(emptyBook(), { ...draft, budget }, { actor: "owner", newId: () => tid("template", 1), at: AT });
}

describe("round 3 prefix allowlist: ls and pwd only (owner decision 2026-12-11)", () => {
  test.each(
    [
      ["cat"],
      ["head"],
      ["tail"],
      ["wc"],
      ["stat"],
      ["file"],
      ["grep"],
      ["diff"],
      ["realpath"],
      ["basename"],
      ["dirname"],
      ["git", "status"],
      ["git", "rev-parse"],
      ["git", "ls-files"],
    ].map((prefix) => ({ prefix, text: prefix.join(" ") })),
  )("round 3: prefix `$text` cannot be saved", ({ prefix }) => {
    expect(savePrefix(prefix).ok).toBe(false);
  });

  test.each([["ls"], ["pwd"]].map((prefix) => ({ prefix, text: prefix.join(" ") })))(
    "round 3 (control): prefix `$text` can be saved and allows",
    ({ prefix }) => {
      expect(savePrefix(prefix).ok).toBe(true);
      expect(realWorktree({ "src/a.ts": "a\n" }).decide([...prefix, "-L"], { prefixAllowlist: [prefix] }).outcome).toBe(
        "allow",
      );
    },
  );
});

describe("round 3 F1 exact argv with an option that names a file", () => {
  test("round 3 F1: `file -f list.txt` (list.txt names .env) is not allowed by prefix or exact argv", () => {
    const wt = realWorktree({ "list.txt": ".env\n", ".env": "x\n" });
    const argv = ["file", "-f", "list.txt"];
    expect(wt.decide(argv, { ...exact(argv), prefixAllowlist: [["file"]] }).outcome).toBe("owner");
  });

  test("round 3 F1: `file -m magic:.env README.md` names .env and is credential, tier 3", () => {
    const wt = realWorktree({ ".env": "x\n", "README.md": "r\n", magic: "m\n" });
    const argv = ["file", "-m", "magic:.env", "README.md"];
    const decision = wt.decide(argv, { ...exact(argv), prefixAllowlist: [["file"]] });
    expect(decision).toMatchObject({ outcome: "owner", tier: 3 });
    expect(decision.reasons).toContain("credential");
  });

  test.each(
    [
      ["grep", "-f", "patterns.txt", "README.md"],
      ["grep", "--file=patterns.txt", "README.md"],
      ["cargo", "build", "--release"],
      ["tool", "-c", "conf.txt"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 3 F1: exact argv `$text` (an option that may name a file) goes to the owner", ({ argv }) => {
    const wt = realWorktree({ "patterns.txt": "x\n", "README.md": "r\n", "conf.txt": "c\n" });
    expect(wt.decide(argv, exact(argv)).outcome).toBe("owner");
  });

  test.each(
    [
      ["cat", "README.md"],
      ["grep", "-n", "x", "README.md"],
      ["wc", "-l", "README.md"],
      ["head", "-n", "3", "README.md"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 3 (control): exact argv `$text` is still allowed", ({ argv }) => {
    expect(realWorktree({ "README.md": "r\n" }).decide(argv, exact(argv)).outcome).toBe("allow");
  });
});

describe("round 3 F2 F3 git is never auto-allowed", () => {
  test.each(
    [
      ["git", "status"],
      ["git", "status", "-vv"],
      ["git", "rev-parse", "--show-toplevel"],
      ["git", "log", "--oneline", "-5"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 3 F2/F3: `$text` is an interpreter without a digest and goes to the owner", ({ argv }) => {
    // Codex's input: an ordinary config (no helpers) and a default hook that runs worktree code.
    const wt = realWorktree({
      ".git/config": "[core]\n\tbare = false\n",
      ".git/hooks/post-index-change": "#!/bin/sh\n./tools/hook\n",
      "tools/hook": "#!/bin/sh\n",
      ".env": "x\n",
    });
    expect(wt.action(argv)).toMatchObject({ interpreter: true, contentDigest: null });
    expect(wt.decide(argv, { ...exact(argv), prefixAllowlist: [argv.slice(0, 2)] }).outcome).toBe("owner");
  });
});

const RUNNER_FILES = {
  "a.sh": "echo a\n",
  "a.js": "1\n",
  "a.ts": "1\n",
  "a.py": "1\n",
  "p.js": "1\n",
  "gen.sh": "echo g\n",
  "prog.awk": "{ print }\n",
  "tools/x.sh": "#!/bin/sh\n",
  "jobs/justfile": "check:\n    sh task.sh\n",
  "jobs/task.sh": "echo j\n",
  "task.sh": "echo root\n",
  "package.json": JSON.stringify({ scripts: { build: "echo build" } }),
};

describe("round 3 F4 F5 content digests only for `<runner> <file>` (owner decision 2026-12-11)", () => {
  test.each([
    {
      name: "F4 A: a Makefile that remakes itself",
      files: { Makefile: "check:\n\techo ok\nMakefile: FORCE\n\tsh gen.sh\n.PHONY: FORCE\nFORCE:\n" },
      argv: ["make", "check"],
    },
    {
      name: "F4 B: a Makefile with load",
      files: { Makefile: "load ./plugin.so\ncheck:\n\techo ok\n" },
      argv: ["make", "check"],
    },
    {
      name: "F4: an implicit rule with CC=./cc",
      files: { Makefile: "CC=./cc\ncheck: a.o\n\techo ok\n" },
      argv: ["make", "check"],
    },
    { name: "F5: just -f jobs/justfile", files: {}, argv: ["just", "-f", "jobs/justfile", "check"] },
    {
      name: "F5: .ONESHELL with cd",
      files: { Makefile: ".ONESHELL:\ncheck:\n\tcd jobs\n\tsh task.sh\n" },
      argv: ["make", "check"],
    },
    { name: "a plain recipe", files: { Makefile: "check:\n\tsh gen.sh\n" }, argv: ["make", "check"] },
    { name: "npm run build", files: {}, argv: ["npm", "run", "build"] },
    { name: "npm install", files: {}, argv: ["npm", "install"] },
    { name: "pnpm build", files: {}, argv: ["pnpm", "build"] },
    { name: "yarn build", files: {}, argv: ["yarn", "build"] },
    { name: "bun run build", files: {}, argv: ["bun", "run", "build"] },
    { name: "bun run a.ts", files: {}, argv: ["bun", "run", "a.ts"] },
    { name: "node -r ./p.js a.js", files: {}, argv: ["node", "-r", "./p.js", "a.js"] },
    { name: "node --require=./p.js a.js", files: {}, argv: ["node", "--require=./p.js", "a.js"] },
    { name: "node a.js with an argument", files: {}, argv: ["node", "a.js", "x"] },
    { name: "sh -e a.sh", files: {}, argv: ["sh", "-e", "a.sh"] },
    { name: "python3 -m mod", files: {}, argv: ["python3", "-m", "mod"] },
    { name: "bun a.ts with a bunfig.toml", files: { "bunfig.toml": "smol = true\n" }, argv: ["bun", "a.ts"] },
    { name: "python3 a.py beside a sitecustomize.py", files: { "sitecustomize.py": "x\n" }, argv: ["python3", "a.py"] },
    { name: "a worktree program", files: {}, argv: ["./tools/x.sh"] },
    { name: "awk -f prog.awk", files: {}, argv: ["awk", "-f", "prog.awk", "a.sh"] },
  ])("round 3: $name has no digest and is never allowed, even by its exact argv", ({ files, argv }) => {
    const wt = realWorktree({ ...RUNNER_FILES, ...files });
    expect(wt.action(argv)).toMatchObject({ interpreter: true, contentDigest: null });
    expect(wt.decide(argv, exact(argv)).outcome).toBe("owner");
  });

  test.each(
    [
      ["sh", "a.sh"],
      ["bash", "a.sh"],
      ["node", "a.js"],
      ["bun", "a.ts"],
      ["python3", "a.py"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 3 (control): `$text` is bound to its file: the grant holds until the file changes", ({ argv }) => {
    const file = argv[1] ?? "";
    const unchanged = realWorktree(RUNNER_FILES);
    expect(grantedThenChanged(unchanged, argv, () => undefined).outcome).toBe("allow");
    const changed = realWorktree(RUNNER_FILES);
    expect(grantedThenChanged(changed, argv, () => changed.write(file, "2\n")).outcome).toBe("owner");
  });
});
