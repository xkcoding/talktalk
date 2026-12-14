import os from "node:os";
import path from "node:path";

import { systemPorts, type Ports, type Random } from "../kernel/ports.ts";
import { Redactor } from "../secrets/redaction.ts";
import { SecretValue } from "../secrets/secret-value.ts";
import { runRecovery } from "../store/recovery.ts";
import { Store } from "../store/store.ts";
import { Authenticator } from "../transport/auth.ts";
import { HelperRegistry, registerTransport } from "../transport/helper-registry.ts";
import { OwnerTokenFile } from "../transport/owner-token.ts";
import type { CommandReceipts } from "../transport/receipts.ts";
import { serveEndpoint } from "../transport/server.ts";
import { projection } from "../transport/snapshot.ts";
import { declareSettings, settingsCommands } from "./commands.ts";
import { acquire, managedHolder } from "./instance.ts";
import { DaemonWorker, DRAIN_MS, startCore, startModules } from "./lifecycle.ts";
import { logBeforeReady, openLog } from "./log.ts";
import { forEachModule, resolveOwnerSurface, type ModuleGraph, type BuildModules } from "./module.ts";
import { CoreRegistry } from "./registry.ts";
import { childEnv, readSettings } from "./settings.ts";
import { startupRecord } from "./startup.ts";

// The builder can mutate the shared port objects. Keep token entropy private.
const tokenRandom: Random = {
  bytes: (count) => crypto.getRandomValues(new Uint8Array(count)),
  next: () => (crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) / 2 ** 32,
};

const finish = () => process.exit(0);

export async function serve(
  root: string,
  build: BuildModules,
  coreVersion: string,
  home = os.homedir(),
  ports: Ports = systemPorts(),
) {
  let requested = false;
  let cancelStartupExit: (() => void) | undefined;
  let shutdown: (() => Promise<number>) | undefined;
  function stop() {
    if (requested) return;
    requested = true;
    // Recovery or bind may be pending. Do not let a stuck startup turn a
    // requested stop into launchd's SIGKILL and an automatic relaunch.
    if (!shutdown) cancelStartupExit = ports.scheduler.after(DRAIN_MS, finish);
    else void shutdown().then(finish, finish);
  }
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  let graph: ModuleGraph;
  let surface: ReturnType<typeof resolveOwnerSurface>;
  let registry: CoreRegistry;
  const environment = () => childEnv(readSettings(root));
  const redactor = new Redactor();
  const safe = (input: unknown) => {
    const result = redactor.data(input);
    return result.ok && JSON.stringify(result.value) === JSON.stringify(input);
  };
  let log: ReturnType<typeof openLog> | undefined;
  let commands: CommandReceipts;
  const directory = path.join(home, "Library", "Logs", "talktalk");
  const core = await startCore({
    stopRequested: () => requested,
    recordStartup: (code) => startupRecord(directory, code),
    scheduler: ports.scheduler,
    log(code, message) {
      try {
        if (log) return log(code, message);
      } catch {
        // Never include arbitrary error text in the launchd stream.
      }
      logBeforeReady(directory, code, message);
    },
    lock: () => acquire(root),
    managedHolder(pid) {
      const uid = process.getuid?.();
      return (
        uid !== undefined &&
        root === path.join(home, "Library", "Application Support", "talktalk") &&
        managedHolder(pid, uid)
      );
    },
    settings() {
      log = openLog(directory, ports.clock, redactor);
      readSettings(root, (entry) => log?.("skipped_path", entry));
    },
    async assemble() {
      graph = build(ports);
      registry = graph.registry ?? new CoreRegistry();
      registry.beginAssembly();
      registerTransport(registry);
      declareSettings(registry);
      registry.registerPersistFilter((value) => redactor.text(value) !== value);
      await forEachModule(graph, (module) => module.declare?.(registry));
    },
    open() {
      registry.sealSchema();
      return Store.open({ path: path.join(root, "core.db"), registry, ports });
    },
    start(store, stopping) {
      return startModules(
        graph.modules,
        (module) => module.start?.({ store, registry, childEnv: environment }),
        (code, message) => this.log(code, message),
        stopping,
      );
    },
    check: () => registry.check(),
    recover: runRecovery,
    async register(store, stopping) {
      commands = settingsCommands(root, store, safe, stopping);
      await forEachModule(graph, (module) => module.register?.({ store, commands, childEnv: environment }));
      return new DaemonWorker(store, { id: "core" });
    },
    ownerSurface() {
      surface = resolveOwnerSurface(graph);
    },
    async listen(authority, store, bootId) {
      const uid = process.getuid?.();
      if (uid === undefined) throw new Error("uid_unavailable");
      const token = new OwnerTokenFile(path.join(root, "run"), uid, tokenRandom).load();
      const secret = SecretValue.fromText(token);
      redactor.register(secret);
      secret.dispose();
      const server = await serveEndpoint({
        root,
        endpoint: "owner",
        uid,
        authority,
        ports,
        bootId,
        coreVersion,
        store,
        commands,
        safe,
        auth: new Authenticator(uid, token, new HelperRegistry(store), ports),
        projection: projection(surface?.records ?? { row: () => [], deleted: () => [] }),
        ...(surface?.presence ? { presence: surface.presence } : {}),
        laneWelcome: async () => {
          throw new Error("owner_only");
        },
        lane: async () => {
          throw new Error("owner_only");
        },
      });
      try {
        authority.remember();
        return server;
      } catch (error) {
        server.close();
        throw error;
      }
    },
  });
  // From here the graceful drain owns the deadline. The startup fallback
  // must never exit while shutdown is settling effects or closing SQLite.
  cancelStartupExit?.();
  if (typeof core === "number") {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    if (requested) finish();
    return core;
  }
  shutdown = core.shutdown;
  if (requested) return shutdown().then(finish, finish);
  process.send?.({ type: "ready" });
  return 0;
}
