import { test, expect } from "bun:test";
import { mkdirSync, existsSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { tid } from "../authz/testing/builders.ts";
import { makeCandidate } from "../dispatch/candidate.ts";
import { digest } from "../dispatch/digest.ts";
import { run } from "../dispatch/git.ts";
import { Redactor } from "../secrets/redaction.ts";
import { archive, workCommit } from "./archive.ts";
import { gitFixture } from "./git-fixture.ts";
import { safeGit } from "./git-safe.ts";

test("INV-FINAL-001 archive applies specs and proves exact inventory, unchecked IDs and clean commit", async () => {
  const { lane, baseSha } = await gitFixture();
  const git = safeGit(lane);
  expect(await workCommit(lane, { candidateSha: baseSha, targetSha: baseSha, ...(await digest(lane)) })).toBe(baseSha);
  writeFileSync(join(lane.worktreePath, "dirty"), "work");
  const candidate = await makeCandidate(lane, tid("attempt", 1), 1, "main", await digest(lane));
  const tip = await workCommit(lane, candidate);
  expect(await git.tree(tip)).toBe(await git.tree(candidate.candidateSha));
  const result = await archive(lane, tip, new Redactor());
  expect(result).toMatchObject({ ok: true, unchecked: ["line-1"] });
  expect(await git.status()).toBe("");
  expect(existsSync(join(lane.worktreePath, "openspec/specs/example/spec.md"))).toBe(true);
}, 30000);
test.each(["partial", "fail", "unexpected", "delta"])(
  "INV-FINAL-001 refuse %s archive without committing or deleting lane",
  async (mode) => {
    const { lane, baseSha } = await gitFixture();
    let injected = false;
    const result = await archive(lane, baseSha, new Redactor(), async ({ worktreePath: dir }, args) => {
      if (mode === "fail")
        return run(dir, ["openspec", "archive", "missing-change", "--yes"], { OPENSPEC_TELEMETRY: "0" });
      const completed = await run(dir, ["openspec", ...args], { OPENSPEC_TELEMETRY: "0" });
      expect(completed.ok).toBe(true);
      if (mode === "partial") mkdirSync(join(dir, "openspec/changes/example"));
      if (mode === "partial") writeFileSync(join(dir, "openspec/changes/example/tasks.md"), "left behind");
      if (mode === "unexpected") writeFileSync(join(dir, "other"), "not in archive");
      if (mode === "delta") unlinkSync(join(dir, "openspec/specs/example/spec.md"));
      injected = true;
      return completed;
    });
    expect(injected).toBe(mode !== "fail");
    expect(result).toMatchObject({ ok: false, reason: "archive_unconfirmed" });
    expect(await safeGit(lane).head()).toBe(baseSha);
    if (mode === "fail") expect(result.output.length).toBeGreaterThan(0);
  },
  30000,
);
