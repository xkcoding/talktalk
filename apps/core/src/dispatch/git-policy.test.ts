import { test, expect } from "bun:test";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Redactor } from "../secrets/redaction.ts";
import { digest } from "./digest.ts";
import { naming } from "./dispatch-txn.ts";
import { validateBase } from "./gate.ts";
import { GitConfigRefused, pinned } from "./git-identity.ts";
import { git, run } from "./git.ts";
import { repository } from "./testing.ts";
import { createTree } from "./worktree.ts";

const config = (repo: string) => join(repo, ".git/config");
function marker(repo: string, name: string) {
  const file = join(repo, ".git", name);
  writeFileSync(file, '#!/bin/sh\n: > "$0.called"\n', { mode: 0o700 });
  return file;
}
const caught = (error: unknown) => error;

test("HIGH-1 configured hooks are refused on dispatch and direct commits", async () => {
  const { repo, baseSha } = await repository();
  const hook = marker(repo, "event");
  appendFileSync(
    config(repo),
    `
[hook "x"]
 event = post-checkout
 event = reference-transaction
 event = post-index-change
 command = "'${hook}'"
`,
  );
  const gate = await validateBase(repo, "example", "main", new Redactor());
  const results = [
    await digest(repo).catch(caught),
    await createTree({ repo, baseSha, ...naming(repo, "example", 1) }).catch(caught),
    await run(repo, ["git", "commit", "--allow-empty", "-m", "test: fixture"], pinned(repo)).catch(caught),
    await run(repo, ["git", "status"]).catch(caught),
  ];
  expect(existsSync(hook + ".called")).toBe(false);
  expect(gate).toMatchObject({
    reject: { details: { reason: "change_invalid", output: expect.stringContaining("hook.") } },
  });
  for (const result of results) expect(result).toBeInstanceOf(GitConfigRefused);
}, 30000);

test("HIGH-1 direct Git checks include keys in linked, nested and pinned repositories", async () => {
  const { repo, baseSha } = await repository();
  const lane = naming(repo, "example", 1);
  expect((await createTree({ ...lane, repo, baseSha })).kind).toBe("completed");
  appendFileSync(config(repo), "\n[include]\n path = missing\n");
  expect(await run("/", ["git", "-C", repo, "status"]).catch(caught)).toBeInstanceOf(GitConfigRefused);
  expect(await run("/", ["git", "--git-dir=" + lane.gitCommonDir, "rev-parse", "HEAD"]).catch(caught)).toBeInstanceOf(
    GitConfigRefused,
  );
  for (const path of [repo, join(repo, "openspec"), lane.worktreePath]) {
    expect(await run(path, ["git", "status"]).catch(caught)).toBeInstanceOf(GitConfigRefused);
  }
  expect(
    await run(repo, ["git", "config", "--includes", "--name-only", "-z", "--list"], pinned(repo)).catch(caught),
  ).toBeInstanceOf(GitConfigRefused);
}, 30000);

test("HIGH-2 reject an equals sign in the driver name before add and checkout", async () => {
  const { repo } = await repository();
  writeFileSync(join(repo, ".gitattributes"), "* filter=a=b\n");
  await git(repo, ["add", ".gitattributes"]);
  await git(repo, ["commit", "-m", "test: attributes"]);
  const baseSha = (await git(repo, ["rev-parse", "HEAD"])).toString().trim();
  const clean = marker(repo, "clean"),
    smudge = marker(repo, "smudge");
  appendFileSync(config(repo), `\n[filter "a=b"]\n clean = "'${clean}'"\n smudge = "'${smudge}'"\n`);
  writeFileSync(join(repo, "new"), "content\n");
  const add = await git(repo, ["add", "new"]).catch(caught);
  const checkout = await createTree({ repo, baseSha, ...naming(repo, "example", 1) }).catch(caught);
  expect([clean, smudge].map((file) => existsSync(file + ".called"))).toEqual([false, false]);
  expect(add).toBeInstanceOf(GitConfigRefused);
  expect(checkout).toBeInstanceOf(GitConfigRefused);
}, 30000);

test("MED-4 direct fetch denies external transports after URL rewriting", async () => {
  const { repo } = await repository();
  const tool = marker(repo, "transport");
  appendFileSync(
    config(repo),
    `
[protocol "ext"]
 allow = always
[url "ext::${tool} %S "]
 insteadOf = fixture:
[remote "origin"]
 url = fixture:local
`,
  );
  const result = await run(repo, ["git", "fetch", "origin"]);
  expect(existsSync(tool + ".called")).toBe(false);
  expect(result.ok).toBe(false);
  expect(result.output).toContain("transport 'ext' not allowed");
});
