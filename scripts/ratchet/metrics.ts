// Ratchet metrics: suppression comments, oversized files, knip findings.
import path from "node:path";

import { repoFiles, run, ROOT } from "../lib/proc.ts";

export interface Baseline {
  suppressions: number;
  knipFindings: number;
  maxFileLines: { limit: number; oversized: Record<string, number> };
}

const SOURCE = /\.(ts|tsx|js|mjs|cjs|css|rs)$/;
const SKIP = /(^|\/)(dist|gen|fixtures)\//;
// These files define the suppression syntax (patterns, messages), they do not suppress anything.
const DEFINES_SUPPRESSIONS = new Set([
  "scripts/lint-rules/rules/suppression-reason.ts",
  "scripts/lint-rules/rules/test-determinism.ts",
  "scripts/ratchet/metrics.ts",
]);
const SUPPRESSION =
  /(\/\/|\/\*)\s*(oxlint|eslint)-disable|(\/\/|\/\*)\s*@ts-expect-error|#!?\[(allow|expect)\(|\/\/\s*quarantine:/g;

/** The line metric excludes upstream Codex bindings; suppression counting still includes them. */
export function isRatchetSource(file: string): boolean {
  return SOURCE.test(file) && !SKIP.test(file) && !file.startsWith("apps/core/src/adapters/codex/generated/");
}

async function sourceFiles(): Promise<string[]> {
  return (await repoFiles(["apps", "packages", "scripts"]))
    .filter((file) => SOURCE.test(file) && !SKIP.test(file))
    .toSorted();
}

export async function countSuppressions(): Promise<{ count: number; where: string[] }> {
  const where: string[] = [];
  for (const file of await sourceFiles()) {
    if (DEFINES_SUPPRESSIONS.has(file)) continue;
    const text = await Bun.file(path.join(ROOT, file)).text();
    for (const match of text.matchAll(SUPPRESSION)) {
      where.push(`${file}:${text.slice(0, match.index).split("\n").length}`);
    }
  }
  return { count: where.length, where };
}

export async function oversizedFiles(limit: number): Promise<Record<string, number>> {
  const oversized: Record<string, number> = {};
  for (const file of (await sourceFiles()).filter(isRatchetSource)) {
    const lines = (await Bun.file(path.join(ROOT, file)).text()).split("\n").length;
    if (lines > limit) oversized[file] = lines;
  }
  return oversized;
}

export async function countKnipFindings(): Promise<{ count: number; report: string }> {
  const result = await run(["node_modules/.bin/knip", "--reporter", "json", "--no-exit-code"]);
  const parsed: unknown = JSON.parse(result.output.slice(result.output.indexOf("{")));
  const issues =
    typeof parsed === "object" && parsed !== null && "issues" in parsed && Array.isArray(parsed.issues)
      ? parsed.issues
      : [];
  let count = 0;
  for (const issue of issues) {
    if (typeof issue !== "object" || issue === null) continue;
    for (const value of Object.values(issue)) {
      if (Array.isArray(value)) count += value.length;
      else if (typeof value === "object" && value !== null) count += Object.keys(value).length;
    }
  }
  const human = count === 0 ? "" : (await run(["node_modules/.bin/knip", "--no-exit-code"])).output;
  return { count, report: human };
}
