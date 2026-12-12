import { test, expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { tid } from "../authz/testing/builders.ts";
import { makeCandidate } from "./candidate.ts";
import { digest } from "./digest.ts";
import { git } from "./git.ts";
import { repository } from "./testing.ts";

test("INV-DISPATCH-012 candidate survives gc without moving branch or changing staged and untracked bytes", () => {
  const { repo, baseSha } = repository();
  const remote = repo + ".git";
  git(repo, ["clone", "--bare", repo, remote]);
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
