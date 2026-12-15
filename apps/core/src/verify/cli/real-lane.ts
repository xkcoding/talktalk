import { mkdtempSync, rmSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { declareSettings, settingsCommands } from "../../daemon/commands.ts";
import { forEachModule, type BuildModules } from "../../daemon/module.ts";
import { CoreRegistry } from "../../daemon/registry.ts";
import { fakePorts } from "../../kernel/fakes.ts";
import { systemPorts } from "../../kernel/ports.ts";
import { Store } from "../../store/store.ts";
import { registerTransport } from "../../transport/helper-registry.ts";
import { checkoutState, supervisor } from "./checkout.ts";
import { buildE2E, type CreateObservers } from "./owner.ts";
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

const childEnv = () => ({});

export async function checkWiring(build?: BuildModules, parent = tmpdir()) {
  if (realpathSync(parent) !== parent) throw new Refusal("unsafe wiring directory");
  const dir = mkdtempSync(join(parent, "u1-wiring-"));
  try {
    const ports = fakePorts();
    const builder = build ?? (await import("../../modules.ts")).buildModules;
    const graph = builder(ports);
    const registry = graph.registry ?? new CoreRegistry();
    registry.beginAssembly();
    registerTransport(registry);
    declareSettings(registry);
    await forEachModule(graph, (module) => module.declare?.(registry));
    registry.sealSchema();
    const store = Store.open({ path: join(dir, "core.db"), registry, ports });
    try {
      // Offline inspection never starts executors, recovers work or binds a listener.
      const commands = settingsCommands(
        dir,
        store,
        () => false,
        () => true,
      );
      await forEachModule(graph, (module) => module.register?.({ store, commands, childEnv }));
      const required = ["dispatch.openLane", "dispatch.stop", "verification.requested", "verification.final"];
      if (required.every((type) => registry.effect(type))) return builder;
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

export async function preflight(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  root: string,
  build?: BuildModules,
) {
  const request = parseRun(argv, env);
  const run = checkCheckout(root, request.id);
  const provider = checkPins(root, request.manifest);
  const builder = await checkWiring(build, join(root, "node_modules"));
  checkSockets(run);
  return { request, run, builder, provider };
}

function isProvider(value: unknown): value is { createObservers: CreateObservers } {
  return (
    !!value && typeof value === "object" && "createObservers" in value && typeof value.createObservers === "function"
  );
}

if (import.meta.main) {
  try {
    const { request, run, builder, provider } = await preflight(Bun.argv.slice(2), process.env, process.cwd());
    if (request.mode === "--run") {
      const entry = join(process.cwd(), "apps/core/src/main.ts");
      if (!provider) throw new Refusal("C16 live fixture and journal observations unavailable");
      const source: unknown = await import(provider);
      if (!isProvider(source)) throw new Refusal("invalid C16 observer entry");
      const { steps } = buildE2E(builder, source.createObservers)(systemPorts());
      if (!(await supervise(run, request.manifest, { entry, steps }))) throw new Refusal("live observations failed");
    }
  } catch (error) {
    console.error(error instanceof Refusal ? error.message : "preflight failed");
    process.exitCode = 1;
  }
}
