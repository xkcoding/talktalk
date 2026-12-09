// S1 spike entry point. Usage: s1 <claude|codex|agy|omp|keychain|memory|all> [--evidence DIR]
import { runClaude } from "./claude.ts";
import { runCodex } from "./codex.ts";
import { runAcp } from "./acp.ts";
import { runKeychain } from "./keychain.ts";
import { runMemory } from "./memory.ts";
import { setEvidenceDir, type CheckResult } from "./util.ts";

const args = process.argv.slice(2);
const evIdx = args.indexOf("--evidence");
if (evIdx >= 0 && args[evIdx + 1]) {
  setEvidenceDir(args[evIdx + 1]!);
  args.splice(evIdx, 2);
}
const which = args[0] ?? "all";

console.log(
  `s1 core: bun=${Bun.version} execPath=${process.execPath} compiled=${import.meta.url.includes("$bunfs") || Bun.main.includes("$bunfs")} pid=${process.pid}`,
);

const checks: Record<string, () => Promise<CheckResult>> = {
  claude: runClaude,
  codex: runCodex,
  agy: () => runAcp("agy"),
  omp: () => runAcp("omp"),
  keychain: runKeychain,
  memory: runMemory,
};

const order = which === "all" ? ["keychain", "claude", "codex", "agy", "omp", "memory"] : which.split(",");
const results: CheckResult[] = [];
for (const name of order) {
  const fn = checks[name];
  if (!fn) {
    console.error(`unknown check: ${name}`);
    process.exit(2);
  }
  results.push(await fn());
}
console.log("\n=== SUMMARY ===");
for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.check}  ${JSON.stringify(r.steps)}`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
