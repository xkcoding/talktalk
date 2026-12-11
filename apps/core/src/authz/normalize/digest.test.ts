import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { nodeFs } from "./fs.ts";
import { normalize } from "./normalize.ts";

function worktree(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "authz-digest-")));
  const write = (name: string, content: string) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  };
  for (const [name, content] of Object.entries(files)) write(name, content);
  const digest = (command: string) => {
    const result = normalize({ type: "command", command, cwd: root }, { worktree: root, fs: nodeFs });
    if (!result.ok) throw new Error(result.error.detail);
    expect(result.action.interpreter).toBe(true);
    return result.action.contentDigest;
  };
  return { root, write, digest };
}

const makefile = (deploy: string, other: string) =>
  `build: gen\n\tbun scripts/b.ts\ngen:\n\techo gen\ndeploy:\n\t${deploy}\nother:\n\t${other}\n`;
const pkg = (build: string) => JSON.stringify({ scripts: { build, test: "bun test" } });

describe("content digest", () => {
  test("digest: `bun run scripts/x.ts` covers the script; a changed script changes the digest", () => {
    const wt = worktree({ "scripts/x.ts": "console.log(1);\n" });
    const before = wt.digest("bun run scripts/x.ts");
    expect(before).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(wt.digest("bun run scripts/x.ts")).toBe(before);
    wt.write("scripts/x.ts", "console.log(2);\n");
    expect(wt.digest("bun run scripts/x.ts")).not.toBe(before);
  });

  test("digest: `npm run build` covers the script body and the worktree files it names", () => {
    const wt = worktree({ "package.json": pkg("bun scripts/build.ts --out dist"), "scripts/build.ts": "1\n" });
    const before = wt.digest("npm run build");
    expect(before).not.toBeNull();
    wt.write("scripts/build.ts", "2\n");
    const afterFile = wt.digest("npm run build");
    expect(afterFile).not.toBe(before);
    wt.write("package.json", pkg("bun scripts/build.ts --out dist2"));
    expect(wt.digest("npm run build")).not.toBe(afterFile);
  });

  test("digest: a Makefile target covers its recipe and its prerequisites, not unrelated targets", () => {
    const wt = worktree({ Makefile: makefile("echo one", "x"), "scripts/b.ts": "b\n" });
    const build = wt.digest("make build");
    expect(build).not.toBeNull();
    wt.write("Makefile", makefile("echo one", "y"));
    expect(wt.digest("make build")).toBe(build);
    wt.write("Makefile", makefile("echo one", "y").replace("echo gen", "echo changed"));
    expect(wt.digest("make build")).not.toBe(build);
    expect(wt.digest("make")).toBe(wt.digest("make build"));
  });

  test("digest: a justfile recipe is bound to its body", () => {
    const wt = worktree({ justfile: "check:\n    bun scripts/c.ts\n", "scripts/c.ts": "1\n" });
    const before = wt.digest("just check");
    wt.write("justfile", "check:\n    bun scripts/c.ts --bail\n");
    expect(wt.digest("just check")).not.toBe(before);
  });

  test("digest: a worktree program is covered by its own content", () => {
    const wt = worktree({ "bin/tool": "#!/bin/sh\necho a\n" });
    const before = wt.digest("./bin/tool --flag");
    wt.write("bin/tool", "#!/bin/sh\necho b\n");
    expect(wt.digest("./bin/tool --flag")).not.toBe(before);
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
  ])("digest: $name gives an unresolvable runner a null digest", ({ files, command }) => {
    expect(worktree(files).digest(command)).toBeNull();
  });
});
