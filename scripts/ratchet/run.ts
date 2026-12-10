// Ratchet runner (ADR 0003 §2.3): metrics may only shrink.
//   bun scripts/ratchet/run.ts                 check all metrics
//   bun scripts/ratchet/run.ts --metric knip   check one metric (suppressions | lines | knip)
//   bun scripts/ratchet/run.ts --update        lower the baseline to the current values
import path from "node:path";

import { ROOT } from "../lib/proc.ts";
import { countKnipFindings, countSuppressions, oversizedFiles, type Baseline } from "./metrics.ts";

const BASELINE = path.join(ROOT, "scripts/ratchet/baseline.json");
const args = process.argv.slice(2);
const update = args.includes("--update");
const only = args.includes("--metric") ? args[args.indexOf("--metric") + 1] : undefined;
const wants = (metric: string) => only === undefined || only === metric;

const file: Baseline & { $comment?: string } = await Bun.file(BASELINE).json();
const problems: string[] = [];
const stale: string[] = [];
const next = structuredClone(file);

function compare(name: string, current: number, baseline: number, detail: string, fix: string) {
  console.log(`${name}: ${current} (baseline ${baseline})`);
  if (current > baseline) problems.push(`${name} rose from ${baseline} to ${current}. ${fix}\n${detail}`);
  if (current < baseline) stale.push(`${name}: ${baseline} -> ${current}`);
}

if (wants("suppressions")) {
  const { count, where } = await countSuppressions();
  compare(
    "suppressions",
    count,
    file.suppressions,
    where.map((w) => `  ${w}`).join("\n"),
    "Fix the code instead of suppressing the check; a suppression needs a reason and lowers nobody's bar.",
  );
  next.suppressions = Math.min(file.suppressions, count);
}

if (wants("lines")) {
  const { limit, oversized: allowed } = file.maxFileLines;
  const current = await oversizedFiles(limit);
  console.log(
    `max file lines: ${Object.keys(current).length} file(s) over ${limit} lines (baseline ${Object.keys(allowed).length})`,
  );
  for (const [name, lines] of Object.entries(current)) {
    const ceiling = allowed[name];
    if (ceiling === undefined)
      problems.push(`${name} has ${lines} lines (limit ${limit}). Split it by responsibility.`);
    else if (lines > ceiling)
      problems.push(`${name} grew from ${ceiling} to ${lines} lines (limit ${limit}). Split it instead of growing it.`);
    else if (lines < ceiling) stale.push(`${name}: ${ceiling} -> ${lines} lines`);
  }
  for (const name of Object.keys(allowed)) if (!(name in current)) stale.push(`${name}: now within ${limit} lines`);
  next.maxFileLines.oversized = Object.fromEntries(
    Object.entries(current).flatMap(([name, lines]) => {
      const ceiling = allowed[name];
      return ceiling === undefined ? [] : [[name, Math.min(ceiling, lines)]];
    }),
  );
}

if (wants("knip")) {
  const { count, report } = await countKnipFindings();
  compare("knip findings", count, file.knipFindings, report, "Delete the dead code/dependency, or wire it up.");
  next.knipFindings = Math.min(file.knipFindings, count);
}

if (update) {
  if (problems.length > 0) {
    console.error(`Refusing to update: baselines may only shrink.\n${problems.join("\n")}`);
    process.exit(1);
  }
  await Bun.write(BASELINE, `${JSON.stringify(next, null, 2)}\n`);
  console.log(stale.length === 0 ? "baseline unchanged" : `baseline lowered:\n  ${stale.join("\n  ")}`);
  process.exit(0);
}

if (problems.length > 0) console.error(`\nRatchet regressions:\n${problems.join("\n")}`);
if (stale.length > 0) {
  console.error(
    `\nBaseline is stale (things improved). Lock it in with \`bun run ratchet:update\`:\n  ${stale.join("\n  ")}`,
  );
}
process.exit(problems.length + stale.length === 0 ? 0 : 1);
