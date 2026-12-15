import { expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { digest } from "./digest.ts";
import { pinned } from "./git-identity.ts";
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

test("lazy fetch never invokes a planted ssh command", async () => {
  const { repo } = await repository();
  const tree = (await git(repo, ["rev-parse", "HEAD^{tree}"])).toString().trim();
  const ssh = script(join(repo, "ssh"), 'touch "$0.called"\nexit 1');
  appendFileSync(
    join(repo, ".git/config"),
    `
[core]
  repositoryFormatVersion = 1
  sshCommand = "'${ssh}'"
[extensions]
  partialClone = origin
[remote "origin"]
  promisor = true
  url = ssh://example.invalid/x
`,
  );
  unlinkSync(join(repo, ".git/objects", tree.slice(0, 2), tree.slice(2)));
  const args = ["ls-tree", "-r", "HEAD"];
  const errors = await Promise.allSettled([digest(repo), git(repo, args)]);
  const direct = await run(repo, ["git", ...args], pinned(repo));
  expect(existsSync(ssh + ".called")).toBe(false);
  expect(direct.ok).toBe(false);
  expect(direct.interrupted).toBeFalsy();
  for (const error of errors)
    expect(error).toMatchObject({
      status: "rejected",
      reason: { name: "GitConfigRefused", key: "extensions.partialclone" },
    });
});
