import type { ReactNode } from "react";

import { isIconName, type IconName } from "../icons/registry.ts";

export interface ModulePaneContext {
  readonly stale: boolean;
  readonly asOf: string | null;
}

export interface ShellModule {
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly order?: number;
  readonly render: (ctx: ModulePaneContext) => ReactNode;
}

export type RegisterResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "unknown_icon" | "duplicate_id" };

export interface ModuleRegistry {
  register(mod: ShellModule): RegisterResult;
  registerDynamic(mod: Omit<ShellModule, "icon"> & { readonly icon: string }): RegisterResult;
  unregister(id: string): void;
  list(): readonly ShellModule[];
  get(id: string): ShellModule | undefined;
  subscribe(listener: () => void): () => void;
}

export type RegistryLogger = (message: string) => void;

export function createModuleRegistry(
  initial: readonly ShellModule[] = [],
  logger: RegistryLogger = (msg) => console.error(msg),
): ModuleRegistry {
  const modules = new Map<string, ShellModule>();
  const listeners = new Set<() => void>();
  let snapshot: readonly ShellModule[] = [];

  const refresh = (): void => {
    snapshot = [...modules.values()].toSorted((a, b) => (a.order ?? 100) - (b.order ?? 100));
    for (const listener of listeners) listener();
  };

  const registry: ModuleRegistry = {
    register(mod) {
      return registry.registerDynamic(mod);
    },
    registerDynamic(mod) {
      if (!isIconName(mod.icon)) {
        logger(`module "${mod.id}" refused: unknown icon "${mod.icon}"`);
        return { ok: false, reason: "unknown_icon" };
      }
      if (modules.has(mod.id)) {
        logger(`module "${mod.id}" refused: duplicate id`);
        return { ok: false, reason: "duplicate_id" };
      }
      modules.set(mod.id, { ...mod, icon: mod.icon });
      refresh();
      return { ok: true };
    },
    unregister(id) {
      if (!modules.delete(id)) return;
      refresh();
    },
    list() {
      return snapshot;
    },
    get(id) {
      return modules.get(id);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  for (const mod of initial) {
    registry.register(mod);
  }
  return registry;
}
