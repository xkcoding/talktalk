import { test, expect } from "bun:test";
import { writeFileSync, symlinkSync, lstatSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { digest } from "./digest.ts";
import { readRegular } from "./regular-file.ts";
import { repository } from "./testing.ts";
import { writingRace } from "./writing-race.ts";
test("INV-DISPATCH-005 duplicate triggers and agent still writing", async () => {
  expect(await writingRace()).toBe(0);
});
test("INV-DISPATCH-005 ignored bytes and symlink targets stay outside digest", async () => {
  const { repo } = await repository();
  writeFileSync(join(repo, ".gitignore"), "ignored\n");
  symlinkSync("ignored", join(repo, "link"));
  const before = await digest(repo);
  writeFileSync(join(repo, "ignored"), "x");
  expect(await digest(repo)).toEqual(before);
  writeFileSync(join(repo, "not ignored\n"), "new");
  expect(await digest(repo)).not.toEqual(before);
});

test("INV-DISPATCH-005 swapped dirty file is rejected before reading", async () => {
  const { repo } = await repository();
  const file = join(repo, "swapped");
  writeFileSync(file, "old");
  const before = lstatSync(file);
  unlinkSync(file);
  symlinkSync("openspec/changes/example/tasks.md", file);
  expect(() => readRegular(file, before)).toThrow();
  unlinkSync(file);
  expect(Bun.spawnSync(["mkfifo", file]).exitCode).toBe(0);
  expect(() => readRegular(file, before)).toThrow("Unstable file");
});
