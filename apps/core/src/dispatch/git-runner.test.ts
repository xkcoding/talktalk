import { expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { git, run } from "./git.ts";
import { repository } from "./testing.ts";

function script(path: string, body = 'touch "$0.called"') {
  writeFileSync(path, "#!/bin/sh\n" + body + "\n", { mode: 0o700 });
  return path;
}

test("relative PATH cannot substitute git or another tool", async () => {
  const { repo, baseSha } = await repository();
  mkdirSync(join(repo, "bin"));
  const fake = script(join(repo, "bin/git"));
  const tool = script(join(repo, "bin/tt-fake-tool"));
  const original = process.env["PATH"];
  try {
    process.env["PATH"] = "bin:/usr/bin";
    const head = await git(repo, ["rev-parse", "HEAD"]);
    const version = await run(repo, ["git", "--version"]);
    const missing = await run(repo, ["tt-fake-tool"]).catch((error: unknown) => error);
    expect([fake, tool].map((file) => existsSync(file + ".called"))).toEqual([false, false]);
    expect(head.toString().trim()).toBe(baseSha);
    expect(version.output).toMatch(/^git version \d+\./);
    expect(missing).toMatchObject({ code: "ENOENT" });
  } finally {
    if (original === undefined) delete process.env["PATH"];
    else process.env["PATH"] = original;
  }
});
