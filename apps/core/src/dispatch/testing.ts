import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { git } from "./git.ts";

export async function repository(valid = true) {
  const repo = mkdtempSync(join(tmpdir(), "repository-"));
  const path = join(repo, "openspec/changes/example");
  mkdirSync(join(path, "specs/example"), { recursive: true });
  writeFileSync(join(path, "tasks.md"), "- [ ] manual: review this\n");
  writeFileSync(join(path, "proposal.md"), "## Why\n\nExample.\n\n## What Changes\n\nA change.\n");
  writeFileSync(
    join(path, "specs/example/spec.md"),
    valid
      ? "## ADDED Requirements\n\n### Requirement: Example\nThe owner SHALL see a result.\n\n#### Scenario: Result\n- **WHEN** done\n- **THEN** show it\n"
      : "invalid",
  );
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.name", "Fixture"]);
  await git(repo, ["config", "user.email", "fixture@example.invalid"]);
  await git(repo, ["add", "--", "openspec"]);
  await git(repo, ["commit", "-m", "test: seed change"]);
  return { repo, path, baseSha: (await git(repo, ["rev-parse", "HEAD"])).toString().trim() };
}
