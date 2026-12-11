import type { ModuleRegistry } from "../app/module-registry.ts";
import { SettingsModule } from "../settings/SettingsModule.tsx";
import { labelOf } from "../status/index.ts";
import { LanesModule } from "./LanesModule.tsx";
import type { WorkSurfaceChannel } from "./use-topic-rows.ts";

export interface WorkSurfaceOptions {
  /** OpenSpec change ids for the dispatch sheet; omitted, the board offers no dispatch. */
  readonly changes?: readonly string[];
}

/**
 * Register C14's destinations through C4's module registry (task 8.1): 等你处理, 任务 and 设置.
 * Each pane subscribes to its topics while shown and sends commands through the channel.
 */
export function registerWorkSurfaces(
  registry: ModuleRegistry,
  channel: WorkSurfaceChannel,
  options: WorkSurfaceOptions = {},
): void {
  const changes = options.changes ?? [];
  registry.register({
    id: "needs-you",
    label: labelOf("bot.needs_owner"),
    icon: "inbox",
    order: 10,
    render: (ctx) => <LanesModule channel={channel} stale={ctx.stale} home="needs-you" changes={changes} />,
  });
  registry.register({
    id: "lanes",
    label: "任务",
    icon: "list-todo",
    order: 20,
    render: (ctx) => <LanesModule channel={channel} stale={ctx.stale} home="board" changes={changes} />,
  });
  registry.register({
    id: "settings",
    label: "设置",
    icon: "settings",
    order: 90,
    render: (ctx) => <SettingsModule channel={channel} stale={ctx.stale} />,
  });
}
