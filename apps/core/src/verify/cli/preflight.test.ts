import { expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { git } from "../../dispatch/git.ts";
import { repository } from "../../dispatch/testing.ts";
import { supervisor } from "./checkout.ts";
import { manifestDigest } from "./pins.ts";
import { preflight } from "./real-lane.ts";

test("a wrong manifest refuses before a side-effecting module can run", async () => {
  const { repo } = await repository();
  for (const name of [
    supervisor,
    "apps/core/src/main.ts",
    "apps/core/src/adapters/codex/generator-manifest.json",
    "apps/core/src/adapters/codex/CODEX_VERSION",
    "bun.lock",
  ]) {
    const file = join(repo, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
  }
  await git(repo, ["add", "--", "apps", "bun.lock"]);
  await git(repo, ["commit", "-m", "test: pin supervisor"]);
  mkdirSync(join(repo, "node_modules"));
  const marker = join(repo, "marker");
  const mark = () => writeFileSync(marker, "called");
  const wrong = "0".repeat(64);
  expect(manifestDigest(repo)).not.toBe(wrong);
  for (const mode of ["--check", "--run"]) {
    const env = mode === "--run" ? { TT_REAL_AGENTS: "1" } : {};
    const refusal = await preflight([mode, "--id", "a123", "--manifest-sha256", wrong], env, repo, () => {
      mark();
      return { modules: [{ name: "effect", declare: mark, start: mark, register: mark }] };
    }).catch((error: unknown) => error);
    expect(existsSync(marker)).toBe(false);
    expect(refusal).toMatchObject({ message: "import manifest mismatch" });
  }
}, 15000);
