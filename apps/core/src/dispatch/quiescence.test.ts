import { test, expect } from "bun:test";
import { writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { digest } from "./digest.ts";
import { repository } from "./testing.ts";
import { writingRace } from "./writing-race.ts";
test("INV-DISPATCH-005 duplicate triggers and agent still writing", async () => {
  expect(await writingRace()).toBe(0);
});
test("INV-DISPATCH-005 ignored bytes and symlink targets stay outside digest", () => {
  const { repo } = repository();
  writeFileSync(join(repo, ".gitignore"), "ignored\n");
  symlinkSync("ignored", join(repo, "link"));
  const before = digest(repo);
  writeFileSync(join(repo, "ignored"), "x");
  expect(digest(repo)).toEqual(before);
  writeFileSync(join(repo, "not ignored\n"), "new");
  expect(digest(repo)).not.toEqual(before);
});
