import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { git } from "./git.ts";

export function repository(valid = true) {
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
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.name", "Fixture"]);
  git(repo, ["config", "user.email", "fixture@example.invalid"]);
  git(repo, ["add", "--", "openspec"]);
  git(repo, ["commit", "-m", "test: seed change"]);
  return { repo, path, baseSha: git(repo, ["rev-parse", "HEAD"]).toString().trim() };
}
