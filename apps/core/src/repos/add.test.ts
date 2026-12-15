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
test("detect scripts and OpenSpec as separate local checks", async () => {
  const { path, add, store } = setup();
  writeFileSync(join(project(path), "package.json"), JSON.stringify({ scripts: { "check:fast": "a", test: "b" } }));
  const { defaultChecks, checksConfirmed } = await add();
  expect(checksConfirmed).toBe(false);
  expect(defaultChecks.map((c) => c.argv)).toEqual([
    ["bun", "run", "check:fast"],
    ["bun", "run", "test"],
    ["openspec", "validate", "<id>", "--strict"],
  ]);
  expect(new Set(defaultChecks.map((c) => c.id)).size).toBe(3);
  for (const check of defaultChecks) {
    expect(check.id).toMatch(/^[a-z0-9-]{1,64}$/);
    expect(check).toMatchObject({ source: "detected", sideEffects: "none" });
  }
  store.close();
});
test.each(["fifo", "oversized", "malformed"])(
  "detect skips %s package.json without refusing registration",
  async (kind) => {
    const { path, home, add, store } = setup(),
      pkg = join(project(path), "package.json");
    if (kind === "fifo") {
      const pipe = join(home, "pipe");
      expect(Bun.spawnSync(["mkfifo", pipe]).exitCode).toBe(0);
      symlinkSync(pipe, pkg);
    } else writeFileSync(pkg, kind === "oversized" ? " ".repeat(1024 * 1024 + 1) : "{");
    const row = await add();
    expect(row.defaultChecks.map((c) => c.argv[0])).toEqual(kind === "fifo" ? ["openspec"] : []);
    store.close();
  },
);
test.each(["home", "parent", "alias", "root"])("refuse a repository containing home: %s", async (kind) => {
  const { store, home, run } = setup();
  const parent = join(home, "..");
  const alias = join(home, "alias");
  project(home);
  project(parent);
  symlinkSync(parent, alias);
  const path = kind === "root" ? "/" : kind === "alias" ? alias : kind === "home" ? home : parent;
  expect(await run("repo.add", { path })).toMatchObject({
    ok: false,
    error: { code: "invalid_args", details: { field: "path" } },
  });
  expect(store.snapshot(["repos"]).records).toEqual([]);
  store.close();
});
test("accept a sibling of the real home", async () => {
  const { store, home, add } = setup();
  expect((await add(project(join(home, "..", "owner-project")))).label).toBe("owner-project");
  store.close();
});
