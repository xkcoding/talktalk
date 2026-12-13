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

test("INV-DISPATCH-012 candidate survives gc without moving branch or changing staged and untracked bytes", () => {
  const { repo, baseSha } = repository();
  const remote = repo + ".git";
  expect(run(repo, ["git", "clone", "--bare", repo, remote]).ok).toBe(true);
  git(repo, ["remote", "add", "origin", remote]);
  const staged = join(repo, "staged"),
    loose = join(repo, "loose");
  writeFileSync(staged, "stage");
  git(repo, ["add", "--", "staged"]);
  writeFileSync(loose, "new");
  const snapshot = () => [
    git(repo, ["show-ref", "--heads"]),
    readFileSync(join(repo, ".git/index")),
    readFileSync(staged),
    readFileSync(loose),
    digest(repo),
  ];
  const before = snapshot();
  const id = tid("attempt", 1);
  const build = () => makeCandidate(repo, id, 1, "main", digest(repo));
  const c = build();
  expect(c.targetSha).toBe(baseSha);
  expect(build()).toEqual(c);
  expect(snapshot()).toEqual(before);
  git(repo, ["gc", "--prune=now"]);
  expect(
    git(repo, ["rev-parse", "refs/talktalk/candidates/" + id + "/1"])
      .toString()
      .trim(),
  ).toBe(c.candidateSha);
  for (const name of ["staged", "loose"])
    expect(git(repo, ["show", c.candidateSha + ":" + name])).toEqual(readFileSync(join(repo, name)));
  writeFileSync(loose, "changed");
  expect(build).toThrow("collision");
  expect(() => makeCandidate(repo, id, 2, "main", c)).toThrow("changed");
}, 30_000);

test("INV-DISPATCH-012 core candidate ignores attribute drivers and reference hooks", () => {
  const { repo, baseSha } = repository();
  const place = naming(repo, "example", 1);
  expect(createTree({ ...place, repo, baseSha }).kind).toBe("completed");
  git(repo, ["remote", "add", "origin", repo]);
  const marker = join(repo, ".git", "filter-called");
  const hook = join(repo, ".git", "hook-called");
  git(repo, ["config", "filter.fixture.clean", `touch "${marker}" && cat`]);
  writeFileSync(join(repo, ".git/hooks/reference-transaction"), `#!/bin/sh\ntouch "${hook}"\n`, { mode: 0o700 });
  writeFileSync(join(place.worktreePath, ".gitattributes"), "* filter=fixture text\n");
  writeFileSync(join(place.worktreePath, "openspec/changes/example/tasks.md"), "raw\r\n");
  const c = makeCandidate(place, tid("attempt", 2), 1, "main", digest(place));
  expect([existsSync(marker), existsSync(hook)]).toEqual([false, false]);
  expect(git(repo, ["show", c.candidateSha + ":openspec/changes/example/tasks.md"]).toString()).toBe("raw\r\n");
}, 30000);

test.each([".git", "commondir", "gitdir", "HEAD", "config.worktree"])(
  "INV-DISPATCH-012 reject substituted lane %s",
  (file) => {
    const { repo, baseSha } = repository(),
      other = repository();
    const place = { repo, ...naming(repo, "example", 1) };
    expect(createTree({ ...place, baseSha }).kind).toBe("completed");
    const path = place.worktreePath;
    const admin = join(repo, ".git/worktrees/example-g1");
    const before = digest(place);
    writeFileSync(
      file === ".git" ? join(path, file) : join(admin, file),
      file === ".git"
        ? "gitdir: " + join(other.repo, ".git") + "\n"
        : file === "HEAD"
          ? "ref: refs/heads/main\n"
          : join(other.repo, ".git") + "\n",
    );
    expect(() => digest(place)).toThrow("Worktree identity");
    expect(() => makeCandidate(place, tid("attempt", 2), 1, "main", before)).toThrow("Worktree identity");
  },
  30000,
);

test("INV-DISPATCH-012 core Git disables lane-writable object indexes at command scope", () => {
  const { repo, baseSha } = repository();
  const place = naming(repo, "example", 1);
  expect(createTree({ ...place, repo, baseSha }).kind).toBe("completed");
  for (const key of ["core.commitGraph", "core.multiPackIndex"]) {
    git(repo, ["config", "--local", key, "true"]);
    for (const root of [repo, place]) {
      expect(git(root, ["config", "--show-scope", "--get", key]).toString().trim()).toBe("command\tfalse");
    }
  }
}, 30000);

test("INV-DISPATCH-012 candidate scans loose objects once per operation", () => {
  const { repo } = repository();
  git(repo, ["remote", "add", "origin", repo]);
  for (let n = 0; n < 8; n++) writeFileSync(join(repo, "loose" + n), String(n));
  const before = digest(repo);
  const scan = spyOn(fs, "readdirSync");
  try {
    makeCandidate(repo, tid("attempt", 1), 1, "main", before);
    const scans = () => scan.mock.calls.filter(([path]) => path === join(repo, ".git/objects")).length;
    expect(scans()).toBe(1);
    digest(repo);
    expect(scans()).toBe(2);
  } finally {
    scan.mockRestore();
  }
}, 30000);
