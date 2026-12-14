import type { Ports } from "../kernel/ports.ts";
import type { Store } from "../store/store.ts";
import type { PresenceSink } from "../transport/presence.ts";
import type { CommandReceipts } from "../transport/receipts.ts";
import type { projection } from "../transport/snapshot.ts";
import { ModuleError } from "./lifecycle.ts";
import { RegistryError, type CoreRegistry } from "./registry.ts";

interface ModuleContext {
  store: Store;
  childEnv(): Record<string, string>;
}

export interface CoreModule {
  readonly name: string;
  /** Declare migrations and record kinds before opening SQLite. */
  declare?(registry: CoreRegistry): void | Promise<void>;
  /** Attach executors and recovery hooks while the store is open, before recovery. */
  start?(context: ModuleContext & { registry: CoreRegistry }): void | Promise<void>;
  /** Attach runtime handlers only after recovery. */
  register?(context: ModuleContext & { commands: CommandReceipts }): void | Promise<void>;
  /** Runs in reverse order, with the store still open. */
  stop?(): void | Promise<void>;
}

export interface ModuleGraph {
  readonly modules: readonly CoreModule[];
  readonly registry?: CoreRegistry;
  /** Provider name for diagnostics when several modules share the graph. */
  readonly ownerSurfaceModule?: string;
  /** Resolved once after registration, when store-backed services are available. */
  ownerSurface?(): {
    records?: Parameters<typeof projection>[0];
    presence?: PresenceSink;
  };
}

export type BuildModules = (ports: Ports) => ModuleGraph;

export function resolveOwnerSurface(graph: ModuleGraph) {
  try {
    return graph.ownerSurface?.();
  } catch (error) {
    if (error instanceof ModuleError) throw error;
    const names = graph.modules.map((module) => module.name);
    const provider = names.find((name) => name === graph.ownerSurfaceModule);
    throw new ModuleError(provider ?? (names.join(", ") || "ownerSurface"), error);
  }
}

/** Keep the module name for diagnostics without forwarding arbitrary exception messages. */
export async function forEachModule(graph: ModuleGraph, visit: (module: CoreModule) => void | Promise<void>) {
  for (const module of graph.modules) {
    try {
      await visit(module);
    } catch (error) {
      if (error instanceof RegistryError) throw error;
      throw new ModuleError(module.name, error);
    }
  }
}
