import { Tooltip } from "@heroui/react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { Icon } from "../icons/Icon.tsx";
import { EmptyPoem, FIRST_LAUNCH_POEM, FIRST_LAUNCH_SLOGAN, FIRST_LAUNCH_SOURCE } from "./EmptyPoem.tsx";
import type { ModuleRegistry } from "./module-registry.ts";

import "./frame.css";

export interface NavigationRequest {
  // Destinations registered by registerWorkSurfaces and the catalogue-only FrameDemo.
  readonly moduleId: "needs-you" | "lanes" | "settings" | "demo-work" | "demo-tasks" | "demo-settings";
  readonly seq: number;
}

interface Selection {
  readonly selectedId: string | null;
  readonly appliedSeq: number | null;
}

export function applyNavigation(
  state: Selection,
  request: NavigationRequest | undefined,
  moduleIds: readonly string[],
): Selection {
  if (!request || !Number.isFinite(request.seq)) return state;
  if (state.appliedSeq !== null && request.seq <= state.appliedSeq) return state;
  return {
    selectedId: moduleIds.includes(request.moduleId) ? request.moduleId : state.selectedId,
    appliedSeq: request.seq,
  };
}

export function useFrameSelection(moduleIds: readonly string[], navigate: NavigationRequest | undefined) {
  const [selection, setSelection] = useState(() =>
    applyNavigation({ selectedId: moduleIds[0] ?? null, appliedSeq: null }, navigate, moduleIds),
  );
  const next = applyNavigation(selection, navigate, moduleIds);
  if (next !== selection) setSelection(next);
  return [next, setSelection] as const;
}

export function recoverNavigationFocus(
  last: Selection,
  selection: Selection,
  tile: { ownerDocument: { activeElement: object | null; body: object }; focus(): void } | null,
) {
  if (!tile || last.appliedSeq === selection.appliedSeq || last.selectedId === selection.selectedId) return;
  // Let the new pane take focus first. Only recover focus lost with the old pane.
  const { activeElement, body } = tile.ownerDocument;
  if (activeElement === body || activeElement === null) tile.focus();
}

export interface AppFrameProps {
  readonly registry: ModuleRegistry;
  readonly navigate?: NavigationRequest | undefined;
  readonly banner?: ReactNode;
  readonly trailing?: ReactNode;
  readonly stale?: boolean;
  readonly asOf?: string | null;
  readonly liveAnnouncement?: string;
}

export function AppFrame({
  registry,
  navigate,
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
  const [selection, setSelection] = useFrameSelection(
    modules.map((mod) => mod.id),
    navigate,
  );
  const activeModule = modules.find((m) => m.id === selection.selectedId) ?? modules[0] ?? null;
  const selectedTile = useRef<HTMLButtonElement>(null);
  const previous = useRef(selection);
  useEffect(() => {
    const last = previous.current;
    previous.current = selection;
    recoverNavigationFocus(last, selection, selectedTile.current);
  }, [selection]);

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
                    ref={selected ? selectedTile : null}
                    type="button"
                    className="shell-rail__tile"
                    aria-label={mod.label}
                    aria-current={selected ? "page" : undefined}
                    data-selected={selected ? "true" : "false"}
                    data-module-id={mod.id}
                    onClick={() => setSelection((state) => ({ ...state, selectedId: mod.id }))}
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
