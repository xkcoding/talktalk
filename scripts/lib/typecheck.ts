import { run } from "./proc.ts";
// `bun run typecheck`: tsc --noEmit for every TypeScript project (or the ones given).
import { loadWorkspace } from "./workspace.ts";

export async function typecheck(tsconfigs: readonly string[]): Promise<{ ok: boolean; output: string }> {
  const results = await Promise.all(
    tsconfigs.map((tsconfig) => run(["node_modules/.bin/tsc", "--noEmit", "-p", tsconfig])),
  );
  const failed = results.filter((result) => result.exitCode !== 0);
  return {
    ok: failed.length === 0,
    output: results
      .map((result, index) => `tsc -p ${tsconfigs[index]}: ${result.exitCode === 0 ? "ok" : `\n${result.output}`}`)
      .join("\n"),
  };
}

if (import.meta.main) {
  const all = (await loadWorkspace()).flatMap((pkg) => pkg.tsconfigs);
  const { ok, output } = await typecheck(process.argv.length > 2 ? process.argv.slice(2) : all);
  console.log(output);
  process.exit(ok ? 0 : 1);
}
