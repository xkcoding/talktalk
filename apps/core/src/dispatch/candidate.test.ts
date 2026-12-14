import { test, expect, spyOn } from "bun:test";
import fs, { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { tid } from "../authz/testing/builders.ts";
import { makeCandidate } from "./candidate.ts";
import { digest } from "./digest.ts";
import { naming } from "./dispatch-txn.ts";
import { git, run } from "./git.ts";
import { repository } from "./testing.ts";
import { createTree } from "./worktree.ts";

test("INV-DISPATCH-012 candidate survives gc without moving branch or changing staged and untracked bytes", async () => {
  const { repo, baseSha } = await repository();
  const remote = repo + ".git";
  expect((await run(repo, ["git", "clone", "--bare", repo, remote])).ok).toBe(true);
  await git(repo, ["remote", "add", "origin", remote]);
  const staged = join(repo, "staged"),
    loose = join(repo, "loose");
  writeFileSync(staged, "stage");
  await git(repo, ["add", "--", "staged"]);
  writeFileSync(loose, "new");
  const snapshot = async () => [
    await git(repo, ["show-ref", "--heads"]),
    readFileSync(join(repo, ".git/index")),
    readFileSync(staged),
    readFileSync(loose),
    await digest(repo),
  ];
  const before = await snapshot();
  const id = tid("attempt", 1);
  const build = async () => await makeCandidate(repo, id, 1, "main", await digest(repo));
  const c = await build();
  expect(c.targetSha).toBe(baseSha);
  expect(await build()).toEqual(c);
  expect(await snapshot()).toEqual(before);
  await git(repo, ["gc", "--prune=now"]);
  expect((await git(repo, ["rev-parse", "refs/talktalk/candidates/" + id + "/1"])).toString().trim()).toBe(
    c.candidateSha,
  );
  for (const name of ["staged", "loose"])
    expect(await git(repo, ["show", c.candidateSha + ":" + name])).toEqual(readFileSync(join(repo, name)));
  writeFileSync(loose, "changed");
  expect(await build().catch((error: unknown) => error)).toMatchObject({
    message: expect.stringContaining("collision"),
  });
  expect(await makeCandidate(repo, id, 2, "main", c).catch((error: unknown) => error)).toMatchObject({
    message: expect.stringContaining("changed"),
  });
}, 30_000);

test("INV-DISPATCH-012 core candidate ignores attribute drivers and reference hooks", async () => {
  const { repo, baseSha } = await repository();
  const place = naming(repo, "example", 1);
  expect((await createTree({ ...place, repo, baseSha })).kind).toBe("completed");
  await git(repo, ["remote", "add", "origin", repo]);
  const marker = join(repo, ".git", "filter-called");
  const hook = join(repo, ".git", "hook-called");
  await git(repo, ["config", "filter.fixture.clean", `touch "${marker}" && cat`]);
  writeFileSync(join(repo, ".git/hooks/reference-transaction"), `#!/bin/sh\ntouch "${hook}"\n`, { mode: 0o700 });
  writeFileSync(join(place.worktreePath, ".gitattributes"), "* filter=fixture text\n");
  writeFileSync(join(place.worktreePath, "openspec/changes/example/tasks.md"), "raw\r\n");
  const c = await makeCandidate(place, tid("attempt", 2), 1, "main", await digest(place));
  expect([existsSync(marker), existsSync(hook)]).toEqual([false, false]);
  expect((await git(repo, ["show", c.candidateSha + ":openspec/changes/example/tasks.md"])).toString()).toBe("raw\r\n");
}, 30000);

test.each([".git", "commondir", "gitdir", "HEAD", "config.worktree"])(
  "INV-DISPATCH-012 reject substituted lane %s",
  async (file) => {
    const { repo, baseSha } = await repository(),
      other = await repository();
    const place = { repo, ...naming(repo, "example", 1) };
    expect((await createTree({ ...place, baseSha })).kind).toBe("completed");
    const path = place.worktreePath;
    const admin = join(repo, ".git/worktrees/example-g1");
    const before = await digest(place);
    writeFileSync(
      file === ".git" ? join(path, file) : join(admin, file),
      file === ".git"
        ? "gitdir: " + join(other.repo, ".git") + "\n"
        : file === "HEAD"
          ? "ref: refs/heads/main\n"
          : join(other.repo, ".git") + "\n",
    );
    expect(await digest(place).catch((error: unknown) => error)).toMatchObject({
      message: expect.stringContaining("Worktree identity"),
    });
    expect(
      await makeCandidate(place, tid("attempt", 2), 1, "main", before).catch((error: unknown) => error),
    ).toMatchObject({ message: expect.stringContaining("Worktree identity") });
  },
  30000,
);

test("INV-DISPATCH-012 core Git disables lane-writable object indexes at command scope", async () => {
  const { repo, baseSha } = await repository();
  const place = naming(repo, "example", 1);
  expect((await createTree({ ...place, repo, baseSha })).kind).toBe("completed");
  for (const key of ["core.commitGraph", "core.multiPackIndex"]) {
    await git(repo, ["config", "--local", key, "true"]);
    for (const root of [repo, place]) {
      expect((await git(root, ["config", "--show-scope", "--get", key])).toString().trim()).toBe("command\tfalse");
    }
  }
}, 30000);

test("INV-DISPATCH-012 candidate scans loose objects once per operation", async () => {
  const { repo } = await repository();
  await git(repo, ["remote", "add", "origin", repo]);
  for (let n = 0; n < 8; n++) writeFileSync(join(repo, "loose" + n), String(n));
  const before = await digest(repo);
  const scan = spyOn(fs, "readdirSync");
  try {
    await makeCandidate(repo, tid("attempt", 1), 1, "main", before);
    const scans = () => scan.mock.calls.filter(([path]) => path === join(repo, ".git/objects")).length;
    expect(scans()).toBe(1);
    await digest(repo);
    expect(scans()).toBe(2);
  } finally {
    scan.mockRestore();
  }
}, 30000);
