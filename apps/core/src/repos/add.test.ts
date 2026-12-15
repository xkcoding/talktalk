import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { setup, project } from "./testing.ts";

test("refused paths never register a repo", async () => {
  const { root, home, path, store, run } = setup();
  const file = join(home, "file");
  writeFileSync(file, "");
  const gitFile = join(home, "gitfile");
  mkdirSync(join(gitFile, "openspec"), { recursive: true });
  writeFileSync(join(gitFile, ".git"), "gitdir: elsewhere");
  const refused = [
    path,
    file,
    gitFile,
    project(root),
    project(join(root, "app")),
    project(join(home, ".hidden", "app")),
    project(join(home, "Library", "app")),
  ];
  for (const name of [".git", "openspec"]) {
    const dir = join(home, "missing-" + name);
    mkdirSync(join(dir, name === ".git" ? "openspec" : ".git"), { recursive: true });
    refused.push(dir);
    const linked = join(home, "linked-" + name);
    mkdirSync(join(linked, name === ".git" ? "openspec" : ".git"), { recursive: true });
    symlinkSync(root, join(linked, name));
    refused.push(linked);
  }
  for (const candidate of refused)
    expect(await run("repo.add", { path: candidate })).toMatchObject({
      ok: false,
      error: { code: "invalid_args", details: { field: "path" } },
    });
  expect(store.snapshot(["repos"]).records).toEqual([]);
  store.close();
});
test("store the real path once and return the same repo id", async () => {
  const { path, home, run, rows, store } = setup();
  const alias = join(home, "alias");
  symlinkSync(project(path), alias);
  const first = await run("repo.add", { path: alias });
  const before = rows();
  expect(before).toMatchObject([{ entity: "repo", label: "app", path, checksConfirmed: false, version: 1 }]);
  for (const result of [first, await run("repo.add", { path })]) {
    expect(result).toMatchObject({ ok: true, value: { repoId: before[0]?.id } });
  }
  expect(rows()).toEqual(before);
  store.close();
});
