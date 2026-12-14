import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { checkoutState, supervisor } from "./checkout.ts";

class Refusal extends Error {}
export function parseRun(argv: readonly string[], env: Record<string, string | undefined>) {
  if (env["CI"] !== undefined || env["GITHUB_ACTIONS"] !== undefined) throw new Refusal("CI refused");
  const [mode, idKey, id, pinKey, manifest] = argv;
  if (
    argv.length !== 5 ||
    (mode !== "--check" && mode !== "--run") ||
    idKey !== "--id" ||
    pinKey !== "--manifest-sha256"
  )
    throw new Refusal("invalid arguments");
  if (mode === "--check" ? env["TT_REAL_AGENTS"] !== undefined : env["TT_REAL_AGENTS"] !== "1")
    throw new Refusal("TT_REAL_AGENTS gate");
  if (!id || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) throw new Refusal("invalid run ID");
  if (!manifest || !/^[a-f0-9]{64}$/.test(manifest)) throw new Refusal("invalid manifest digest");
  return { mode, id, manifest } as const;
}

export function checkCheckout(root: string, id: string) {
  const run = join(root, "target/u1", id);
  if (lstatSync(run, { throwIfNoEntry: false })) throw new Refusal("reused run ID");
  const file = join(root, supervisor);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile() || realpathSync(file) !== file)
    throw new Refusal("unsafe supervisor");
  let issue;
  try {
    issue = checkoutState(root);
  } catch {
    issue = "dirty or unverifiable checkout";
  }
  if (issue) throw new Refusal(issue);
  return run;
}

if (import.meta.main) {
  try {
    const request = parseRun(Bun.argv.slice(2), process.env);
    checkCheckout(process.cwd(), request.id);
    throw new Refusal("wiring unavailable");
  } catch (error) {
    console.error(error instanceof Refusal ? error.message : "preflight failed");
    process.exitCode = 1;
  }
}
