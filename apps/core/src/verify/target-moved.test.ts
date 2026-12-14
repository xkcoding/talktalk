import { test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { tid } from "../authz/testing/builders.ts";
import { git, run } from "../dispatch/git.ts";
import { gitFixture } from "./git-fixture.ts";
import { safeGit } from "./git-safe.ts";
import { targetMoved } from "./target-moved.ts";

test.each(["same", "conflict", "green", "flag", "red"])(
  "target %s against a bare remote",
  async (mode) => {
    const { repo, lane, remote, baseSha } = await gitFixture();
    const safe = safeGit(lane);
    writeFileSync(join(lane.worktreePath, "openspec/work"), "work");
    await safe.stage(["openspec/work"]);
    const tip = await safe.commit("test: work");
    let target = baseSha;
    if (mode !== "same") {
      const path = mode === "conflict" ? "openspec/work" : "upstream";
      writeFileSync(join(repo, path), "upstream");
      await git(repo, ["add", "--", path]);
      await git(repo, ["commit", "-m", "test: move target"]);
      target = (await git(repo, ["rev-parse", "HEAD"])).toString().trim();
      expect((await run(remote, ["git", "fetch", repo, "refs/heads/main:refs/heads/main"])).ok).toBe(true);
    }
    const calls: string[] = [];
    const result = await targetMoved(lane, repo + "-verification", tip, baseSha, ["old"], async (candidate) => {
      calls.push(candidate.candidateSha);
      return {
        candidate,
        evidenceRef: tid("evidence", 2),
        outcome: mode === "red" ? ("code_fail" as const) : ("pass" as const),
        flags: [mode === "flag" ? "new" : "old"],
      };
    });
    expect(result.target).toBe(target);
    expect(result.status).toBe(
      mode === "conflict"
        ? "merge_conflict"
        : mode === "flag"
          ? "awaiting_review"
          : mode === "red"
            ? "reverifyFailed"
            : "ready",
    );
    if (mode === "same" || mode === "conflict") {
      expect(calls).toHaveLength(0);
      expect(await safe.head()).toBe(tip);
    } else {
      const head = await safe.head();
      expect(calls).toEqual([head]);
      expect(await safe.reachable(target, head)).toBe(true);
      expect(await safe.reachable(tip, head)).toBe(true);
      expect(await safe.status()).toBe("");
    }
  },
  30000,
);
