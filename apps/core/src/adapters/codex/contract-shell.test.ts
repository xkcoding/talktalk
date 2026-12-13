import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { renderProfile } from "../../lanes/profile/render.ts";
import { describeOnMacOS } from "../../lanes/testing/support.ts";
import { contractScratch } from "./contract-scratch.test.ts";
import { isolationArguments } from "./launch.ts";
import { contractLayout } from "./real-host-layout.ts";

test("both contract epochs require a non-login shell without changing ordinary launches", () => {
  const recipe = isolationArguments([], "contract");
  const normal = isolationArguments([]);
  if (!recipe.ok || !normal.ok) throw new Error("invalid_recipe");
  expect(recipe.value).toEqual([...normal.value, "-c", "allow_login_shell=false"]);
});

describeOnMacOS("contract zsh startup isolation", () => {
  test("deny system and user zshenv and compiled variants even under synthetic read grants", () => {
    const root = contractScratch(".zsh-test-");
    try {
      const home = path.join(root, "owner");
      const etc = path.join(root, "private/etc");
      const { profile } = contractLayout(root, home, "/bin/cat");
      const file = path.join(root, "test.sb");
      const dirs = [home, etc, profile.worktree];
      for (const dir of dirs) fs.mkdirSync(dir, { recursive: true });
      const targets = [
        path.join(home, ".zshenv"),
        path.join(etc, "zshenv"),
        path.join(profile.worktree, ".zshenv"),
      ].flatMap((p) => [p, p + ".zwc"]);
      const control = path.join(etc, "control");
      for (const p of [...targets, control]) fs.writeFileSync(p, "synthetic");
      const readable = (target: string) =>
        Bun.spawnSync(["/usr/bin/sandbox-exec", "-f", file, "/bin/cat", target], {
          env: { HOME: home, PATH: "/bin:/usr/bin" },
          stdin: "ignore",
          stdout: "ignore",
          stderr: "pipe",
        }).exitCode === 0;
      for (const input of [{ ...profile, denyZshEnv: false }, profile]) {
        const rendered = renderProfile({ ...input, readPaths: [etc, ...targets.slice(0, 2)] }, (p) => p);
        if (!rendered.ok) throw new Error(rendered.error.reason);
        fs.writeFileSync(file, rendered.profile);
        expect(readable(control)).toBe(true);
        expect(targets.filter(readable).length).toBe(input === profile ? 0 : targets.length);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
