import { expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { git } from "../../dispatch/git.ts";
import { repository } from "../../dispatch/testing.ts";
import { supervisor } from "./checkout.ts";
import { checkCheckout } from "./real-lane.ts";

test("packed commits work with loose, packed and detached HEAD and still reject changes", async () => {
  const { repo } = await repository();
  const file = join(repo, supervisor);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "tracked");
  await git(repo, ["add", "--", supervisor]);
  await git(repo, ["commit", "-m", "test: supervisor"]);
  const head = (await git(repo, ["rev-parse", "HEAD"])).toString().trim();
  const check = () => checkCheckout(repo, "a123");
  expect(check()).toBe(join(repo, "target/u1/a123"));
  await git(repo, ["repack", "-ad"]);
  expect(existsSync(join(repo, ".git/objects", head.slice(0, 2), head.slice(2)))).toBe(false);
  expect(check()).toBe(join(repo, "target/u1/a123"));
  await git(repo, ["pack-refs", "--all"]);
  expect(existsSync(join(repo, ".git/refs/heads/main"))).toBe(false);
  expect(check()).toBe(join(repo, "target/u1/a123"));
  await git(repo, ["checkout", "--detach", head]);
  expect(check()).toBe(join(repo, "target/u1/a123"));
  writeFileSync(file, "changed");
  expect(check).toThrow("dirty");
  await git(repo, ["add", "--", supervisor]);
  expect(check).toThrow("dirty");
}, 15000);
