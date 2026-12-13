import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { renderProfile } from "../../lanes/profile/render.ts";
import { describeOnMacOS } from "../../lanes/testing/support.ts";
import { contractScratch } from "./contract-scratch.test.ts";
import { CLIENT_METHODS } from "./envelope.ts";
import { checkSkills } from "./isolation.ts";
import { isolationArguments } from "./launch.ts";
import { contractLayout } from "./real-host-layout.ts";
import { contractRedaction } from "./real-host-redaction.ts";

test("contract launch disables plugin roots and never admits runtime extra roots", () => {
  expect(CLIENT_METHODS.has("skills/extraRoots/set")).toBe(false);
  const args = isolationArguments([]);
  expect(args.ok && args.value.includes("features.plugins=false")).toBe(true);
});

test.each([0, 17])("cursorless skills/list with %i entries preserves the isolation decision", async (count) => {
  const cwd = "/lane";
  const redaction = contractRedaction([], cwd);
  const data = [{ cwd, skills: Array.from({ length: count }, () => ({})), errors: [] }];
  const journal = redaction.line(JSON.stringify({ id: "lifecycle:1", result: { data } }));
  const summary = JSON.parse(journal).result.contractDiscovery;
  expect(summary.entries).toEqual([{ kind: "skills", cwdValid: true, cwdMatches: true, entries: count, errors: 0 }]);
  expect(summary).not.toHaveProperty("cursorNull");
  const value = JSON.parse(redaction.delivery(journal)).result;
  expect(value).not.toHaveProperty("nextCursor");
  const decision = await checkSkills({ request: async () => ({ ok: true, value }) }, cwd);
  expect(decision.ok).toBe(count === 0);
});

// Only synthetic markers under this worktree. Pin cat in place of Codex so the
// test exercises the home exception, not just the denial for child processes.
describeOnMacOS("contract skill isolation", () => {
  test("no discovery root is readable even across a broader read grant", () => {
    const root = contractScratch(".roots-");
    try {
      const home = path.join(root, "owner");
      const { profile } = contractLayout(root, home, "/bin/cat");
      const roots = [
        path.join(home, ".agents/skills"),
        path.join(home, ".codex/skills"),
        path.join(home, ".codex/skills/.system"),
        path.join(home, ".codex/plugins/cache"),
        path.join(root, "private/etc/codex/skills"),
        path.join(root, ".agents/skills"),
        path.join(root, ".codex/skills"),
        path.join(profile.worktree, ".agents/skills"),
        path.join(profile.worktree, ".codex/skills"),
        path.join(profile.worktree, "skills"),
      ];
      const targets = roots.map((dir) => path.join(dir, "probe"));
      targets.push(path.join(profile.worktree, "extra", "SKILL.md"));
      for (const file of targets) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "");
      }
      const profileFile = path.join(root, "test.sb");
      const read = (file: string) =>
        Bun.spawnSync(["/usr/bin/sandbox-exec", "-f", profileFile, "/bin/cat", file], {
          env: { HOME: home, PATH: "/bin:/usr/bin" },
          stdin: "ignore",
          stdout: "ignore",
          stderr: "pipe",
        });
      const control = path.join(profile.worktree, "control");
      fs.writeFileSync(control, "");
      for (const input of [
        { ...profile, readPaths: roots, denyCodexSkills: false },
        { ...profile, readPaths: roots },
        profile,
      ]) {
        const rendered = renderProfile(input, (p) => p);
        if (!rendered.ok) throw new Error(rendered.error.reason);
        fs.writeFileSync(profileFile, rendered.profile);
        expect(read(control).exitCode).toBe(0);
        const readable = targets.filter((file) => read(file).exitCode === 0);
        expect(readable.length).toBe(input.denyCodexSkills ? 0 : targets.length);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
