import { test, expect } from "bun:test";
import { symlinkSync, existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { git } from "../dispatch/git.ts";
import { repository } from "../dispatch/testing.ts";
import { verifyDirectories } from "./verify-dir.ts";

test("detached checkout uses exactly the candidate and restart reaps only private roots", async () => {
  const { repo, baseSha } = await repository();
  const root = repo + "-verify",
    manager = verifyDirectories(repo, root);
  mkdirSync(join(root, "keep"));
  writeFileSync(join(repo, ".gitignore"), "cache\n");
  writeFileSync(join(repo, "cache"), "local");
  await git(repo, ["add", "--", ".gitignore"]);
  await git(repo, ["commit", "-m", "test: change head"]);
  const fresh = await manager.checkout(baseSha);
  expect(fresh.ignoredFilesReused).toBe(false);
  expect(existsSync(join(fresh.dir, ".gitignore"))).toBe(false);
  expect(existsSync(join(fresh.dir, "cache"))).toBe(false);
  expect(readFileSync(join(fresh.dir, "openspec/changes/example/tasks.md"), "utf8")).toContain("manual");
  if (process.platform === "darwin") {
    const cloned = await manager.checkout(baseSha, repo);
    expect(cloned.ignoredFilesReused).toBe(true);
    expect(readFileSync(join(cloned.dir, "cache"), "utf8")).toBe("local");
    await cloned.dispose();
  }
  await verifyDirectories(repo, root).reap();
  expect([fresh.dir, fresh.temp].some((p) => existsSync(p))).toBe(false);
  expect(existsSync(join(root, "keep"))).toBe(true);
  expect((await git(repo, ["worktree", "list"])).toString()).not.toContain(root);
}, 30000);

test("reaping skips a damaged registration and removes healthy orphans", async () => {
  const { repo, baseSha } = await repository();
  const manager = verifyDirectories(repo, repo + "-verify");
  const bad = await manager.checkout(baseSha);
  writeFileSync(join(bad.dir, ".git"), "invalid");
  const good = await manager.checkout(baseSha);
  await manager.reap();
  expect(existsSync(good.dir)).toBe(false);
}, 30000);

test("ignored runner config and preload paths stay out of the checkout", async () => {
  const { repo, baseSha } = await repository();
  writeFileSync(join(repo, ".gitignore"), "bunfig.toml\nsetup.ts\nnode_modules/\ncache\n");
  writeFileSync(join(repo, "bunfig.toml"), '[test]\npreload=["./setup.ts"]');
  writeFileSync(join(repo, "setup.ts"), "process.exit(0)");
  symlinkSync(join(repo, "setup.ts"), join(repo, "cache"));
  mkdirSync(join(repo, "node_modules"));
  writeFileSync(join(repo, "node_modules", "helper.js"), "ignored");
  const checkout = await verifyDirectories(repo, repo + "-verify").checkout(baseSha, repo);
  try {
    expect(
      ["bunfig.toml", "setup.ts", "node_modules", "cache"].filter((p) => existsSync(join(checkout.dir, p))),
    ).toEqual([]);
    expect(checkout.ignoredFilesReused).toBe(false);
  } finally {
    await checkout.dispose();
  }
}, 30000);
