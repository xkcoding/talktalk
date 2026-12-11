import { useState } from "react";

import { StatusIndicator } from "../status/StatusIndicator.tsx";
import { AppFrame } from "./AppFrame.tsx";
import { createModuleRegistry } from "./module-registry.ts";

/**
 * Dev/test-only harness for Playwright frame tests (never bundled into release builds).
 * Driven by `?demo=one-module` or `?demo=unknown-icon`.
 */
export function FrameDemo({ mode }: { readonly mode: string }) {
  const [logs] = useState<string[]>(() => []);
  const [registry] = useState(() => {
    const reg = createModuleRegistry([], (msg) => {
      logs.push(msg);
      console.error(msg);
    });
    if (mode === "one-module") {
      reg.register({
        id: "demo-tasks",
        label: "任务",
        icon: "list-todo",
        order: 1,
        render: () => (
          <div className="flex flex-col gap-4 p-6" data-testid="pane-demo-tasks">
            <div className="flex items-center justify-between gap-4">
              <StatusIndicator status="task.running" placement="row" />
              <time className="text-caption text-muted flex-none whitespace-nowrap">14:02</time>
            </div>
            {Array.from({ length: 24 }, (_, idx) => (
              <div
                key={idx}
                className="bg-surface border-separator text-ui rounded-lg border px-4 py-3"
                data-testid={`demo-row-${idx}`}
              >
                第 {idx + 1} 项任务记录
              </div>
            ))}
          </div>
        ),
      });
      reg.register({
        id: "demo-settings",
        label: "设置",
        icon: "settings",
        order: 2,
        render: () => (
          <div className="p-6" data-testid="pane-demo-settings">
            <p className="text-ui text-foreground m-0">偏好设置面板</p>
          </div>
        ),
      });
    } else if (mode === "unknown-icon") {
      reg.registerDynamic({
        id: "bad-module",
        label: "非法模块",
        icon: "not-a-registered-icon",
        render: () => <div data-testid="pane-bad-module">非法模块</div>,
      });
    }
    return reg;
  });

  return (
    <div className="h-full" data-refusal-log={logs.join("|")}>
      <AppFrame registry={registry} />
    </div>
  );
}
