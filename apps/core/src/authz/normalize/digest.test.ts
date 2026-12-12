import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { laneEnv } from "../testing/worktree.ts";
import { nodeFs } from "./fs.ts";
import { normalize } from "./normalize.ts";

function worktree(files: Record<string, string>) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "authz-digest-")));
  const root = path.join(base, "wt");
  // Runners on PATH outside the worktree (round 5 F7: a runner must resolve to be bound).
  mkdirSync(path.join(base, "bin"), { recursive: true });
  for (const runner of ["node", "bun", "python3"]) writeFileSync(path.join(base, "bin", runner), "#!/bin/sh\n");
  const write = (name: string, content: string) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  };
  for (const [name, content] of Object.entries(files)) write(name, content);
  const digest = (command: string) => {
    const result = normalize(
      { type: "command", command, cwd: root },
      { worktree: root, fs: nodeFs, env: laneEnv(base), home: path.join(base, "home") },
    );
    if (!result.ok) throw new Error(result.error.detail);
    expect(result.action.interpreter).toBe(true);
    return result.action.contentDigest;
  };
  return { root, write, digest };
}

const pkg = (build: string) => JSON.stringify({ scripts: { build, test: "bun test" } });

// Owner decision 2026-12-11 (round 3 F4, F5): only `sh|bash|node|bun|python3 <file>` has a digest.
describe("content digest", () => {
  test.each(["sh scripts/x.sh", "bash scripts/x.sh", "node scripts/x.js", "bun scripts/x.ts", "python3 scripts/x.py"])(
    "digest: `%s` covers its file; a changed file changes the digest",
    (command) => {
      const file = command.split(" ")[1] ?? "";
      const wt = worktree({ [file]: "1\n" });
      const before = wt.digest(command);
      expect(before).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(wt.digest(command)).toBe(before);
      wt.write(file, "2\n");
      expect(wt.digest(command)).not.toBe(before);
    },
  );

  test("digest: creating a bunfig.toml or a sitecustomize.py later removes the digest", () => {
    const wt = worktree({ "x.ts": "1\n", "x.py": "1\n" });
    expect(wt.digest("bun x.ts")).not.toBeNull();
    expect(wt.digest("python3 x.py")).not.toBeNull();
    wt.write("bunfig.toml", "smol = true\n");
    wt.write("sitecustomize.py", "x\n");
    expect(wt.digest("bun x.ts")).toBeNull();
    expect(wt.digest("python3 x.py")).toBeNull();
  });

  test.each([
    { name: "an unparsable Makefile", files: { Makefile: "this is not a makefile\n" }, command: "make deploy" },
    { name: "a missing target", files: { Makefile: "build:\n\techo\n" }, command: "make deploy" },
    { name: "no Makefile", files: {}, command: "make deploy" },
    { name: "an unknown npm script", files: { "package.json": pkg("x") }, command: "npm run lint" },
    { name: "inline code", files: {}, command: "python3 -c 'print(1)'" },
    { name: "a package runner", files: {}, command: "npx some-tool" },
    { name: "a script outside the worktree", files: {}, command: "node /usr/lib/x.js" },
    { name: "a compound command", files: {}, command: "make build && make deploy" },
    { name: "a script run by bun run", files: { "scripts/x.ts": "1\n" }, command: "bun run scripts/x.ts" },
    { name: "an npm script", files: { "package.json": pkg("bun scripts/build.ts") }, command: "npm run build" },
    { name: "a Makefile target", files: { Makefile: "build:\n\techo b\n" }, command: "make build" },
    { name: "a justfile recipe", files: { justfile: "check:\n    echo c\n" }, command: "just check" },
    { name: "a worktree program", files: { "bin/tool": "#!/bin/sh\n" }, command: "./bin/tool --flag" },
    { name: "a runner option", files: { "x.js": "1\n" }, command: "node --require ./x.js x.js" },
    { name: "an argument after the file", files: { "x.sh": "1\n" }, command: "sh x.sh go" },
    { name: "python, not python3", files: { "x.py": "1\n" }, command: "python x.py" },
  ])("digest: $name gives an unresolvable runner a null digest", ({ files, command }) => {
    expect(worktree(files).digest(command)).toBeNull();
  });
});
