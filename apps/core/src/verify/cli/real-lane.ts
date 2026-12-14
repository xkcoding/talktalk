import { mkdtempSync, rmSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { declareSettings, settingsCommands } from "../../daemon/commands.ts";
import type { CoreModule } from "../../daemon/module.ts";
import { systemPorts } from "../../kernel/ports.ts";
import { modules } from "../../modules.ts";
import { Registry } from "../../store/registry.ts";
import { Store } from "../../store/store.ts";
import { registerTransport } from "../../transport/helper-registry.ts";
import { checkoutState, supervisor } from "./checkout.ts";
import { ownerSteps } from "./owner.ts";
import { Refusal, checkPins, freshRoot, checkSockets } from "./pins.ts";
import { supervise } from "./supervisor.ts";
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
  const run = freshRoot(root, id);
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

export function checkWiring(list: readonly CoreModule[] = modules, parent = tmpdir()) {
  if (realpathSync(parent) !== parent) throw new Refusal("unsafe wiring directory");
  const dir = mkdtempSync(join(parent, "u1-wiring-"));
  try {
    const registry = new Registry();
    registerTransport(registry);
    declareSettings(registry);
    for (const module of list) module.declare?.(registry);
    const store = Store.open({ path: join(dir, "core.db"), registry, ports: systemPorts() });
    try {
      const commands = settingsCommands(
        dir,
        store,
        () => false,
        () => true,
      );
      for (const module of list) module.register({ store, commands, childEnv: () => ({}) });
      const required = ["dispatch.openLane", "dispatch.stop", "verification.requested", "verification.final"];
      if (required.every((type) => registry.effect(type))) return;
    } finally {
      store.close();
    }
  } catch {
    // Registration errors are private. Only the owning changes are safe to print.
  } finally {
    rmSync(dir, { recursive: true });
  }
  throw new Refusal("missing wiring: C16 slice1-closed-loop-e2e task 1.1 and the C6 serve follow-up");
}

if (import.meta.main) {
  try {
    const request = parseRun(Bun.argv.slice(2), process.env);
    const run = checkCheckout(process.cwd(), request.id);
    checkWiring(modules, join(process.cwd(), "node_modules"));
    checkSockets(run);
    checkPins(process.cwd(), request.manifest);
    if (request.mode === "--run") {
      const entry = join(process.cwd(), "apps/core/src/main.ts");
      if (!(await supervise(run, request.manifest, { entry, steps: ownerSteps(modules) })))
        throw new Refusal("live observations failed");
    }
  } catch (error) {
    console.error(error instanceof Refusal ? error.message : "preflight failed");
    process.exitCode = 1;
  }
}
