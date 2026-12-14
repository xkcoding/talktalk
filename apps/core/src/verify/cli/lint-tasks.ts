import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseTasks } from "../tasks-md.ts";

// R5 asks whether the author supplied a check. Legacy verification prose
// is report-only: it cannot add any command to the verifier's plan.
const legacyCommand =
  /(?:\b(?:verify|test|check)(?:\s+on macOS)?\s+with|\brun the gates:|\bverify after the follow-up:|\b(?:verify|cover|replay|exercise)\s+[^`.]+?\s+with)\s+`(?:bun (?:test\b|run\b|apps\/|scripts\/)|grep |test |openspec validate )[^`]+`/i;
const legacyManual = /^(?:\d+(?:\.\d+)*\s+)?`manual:`\s+\S/i;
export function coverage(markdown: string) {
  const { tasks, counts } = parseTasks(markdown);
  const missing: number[] = [];
  let legacy = 0;
  for (const task of tasks) {
    if (task.kind === "executable" || task.manual) continue;
    if (task.kind === "unmarked" && (legacyManual.test(task.text) || legacyCommand.test(task.text))) legacy++;
    else missing.push(task.line);
  }
  const total = tasks.length;
  return { total, covered: total - missing.length, missing, legacy, counts };
}
if (import.meta.main) {
  const root = Bun.argv[2];
  if (!root) throw Error("Expected active changes root");
  const changes = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name !== "archive" && !e.name.startsWith("."))
    .map((e) => e.name)
    .toSorted();
  if (!changes.length) throw Error("No active changes");
  console.log("R5 active changes · legacy checks count for documentation only and remain unmarked for automation");
  for (const name of changes) {
    const file = join(root, name, "tasks.md");
    const { total, covered, missing, legacy, counts } = coverage(readFileSync(file, "utf8"));
    const percent = total ? Math.floor((100 * covered) / total) : 0;
    console.log(
      name,
      percent + "%",
      covered + "/" + total,
      "executable",
      counts.executable,
      "manual",
      counts.manual,
      "unmarked",
      counts.unmarked,
      "legacy",
      legacy,
    );
    if (!total || missing.length) process.exitCode = 1;
    for (const line of missing)
      console.error(file + ":" + line + " missing verification command or manual instructions");
  }
}
