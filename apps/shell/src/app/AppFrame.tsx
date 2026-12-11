import { Tooltip } from "@heroui/react";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { Icon } from "../icons/Icon.tsx";
import { EmptyPoem, FIRST_LAUNCH_POEM, FIRST_LAUNCH_SLOGAN, FIRST_LAUNCH_SOURCE } from "./EmptyPoem.tsx";
import type { ModuleRegistry } from "./module-registry.ts";

import "./frame.css";

export interface AppFrameProps {
  readonly registry: ModuleRegistry;
  readonly banner?: ReactNode;
  readonly trailing?: ReactNode;
  readonly stale?: boolean;
  readonly asOf?: string | null;
  readonly liveAnnouncement?: string;
}

export function AppFrame({
  registry,
  banner,
  trailing,
  stale = false,
  asOf = null,
  liveAnnouncement = "",
}: AppFrameProps) {
  const modules = useSyncExternalStore(
    (cb) => registry.subscribe(cb),
    () => registry.list(),
    () => registry.list(),
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => modules[0]?.id ?? null);

  const activeModule =
    (selectedId !== null ? modules.find((m) => m.id === selectedId) : undefined) ?? modules[0] ?? null;

  return (
    <div className="shell-frame" data-testid="app-frame" data-stale={stale ? "true" : "false"}>
      <aside className="shell-rail" aria-label="主导航" data-testid="shell-rail">
        <div className="h-[52px] flex-none" aria-hidden="true" />
        <nav className="flex flex-1 flex-col items-center gap-2 px-3 py-2" aria-label="模块导航">
          {modules.map((mod) => {
            const selected = activeModule?.id === mod.id;
            return (
              <Tooltip key={mod.id} delay={200}>
                <Tooltip.Trigger>
                  <button
                    type="button"
                    className="shell-rail__tile"
                    aria-label={mod.label}
                    aria-current={selected ? "page" : undefined}
                    data-selected={selected ? "true" : "false"}
                    data-module-id={mod.id}
                    onClick={() => setSelectedId(mod.id)}
                  >
                    <Icon name={mod.icon} size={20} />
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Content>{mod.label}</Tooltip.Content>
              </Tooltip>
            );
          })}
        </nav>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="shell-titlebar" data-testid="shell-titlebar">
          <h1 className="text-title text-foreground m-0 min-w-0 truncate">
            {activeModule !== null ? activeModule.label : "躬行"}
          </h1>
          <div className="flex flex-none items-center gap-2" data-testid="titlebar-trailing">
            {!stale ? trailing : null}
          </div>
        </header>

        <div data-testid="pane-banner-slot">{banner}</div>

        <div className="shell-content" data-testid="content-pane">
          {activeModule !== null ? (
            activeModule.render({ stale, asOf })
          ) : (
            <EmptyPoem slogan={FIRST_LAUNCH_SLOGAN} line={FIRST_LAUNCH_POEM} source={FIRST_LAUNCH_SOURCE} />
          )}
        </div>
      </main>

      <output aria-live="polite" aria-atomic="true" className="sr-only" data-testid="live-region">
        {liveAnnouncement}
      </output>
    </div>
  );
}
