import { useCallback, useEffect, useState } from "react";

import { labelOf, StatusCapsule, StatusIndicator, StatusNowProvider } from "../status/index.ts";
import {
  initialConnectionState,
  isConnectionStale,
  reduceConnection,
  visibleCoreBanner,
  type CoreConnectionState,
} from "../transport/connection.ts";
import { AppFrame, type NavigationRequest } from "./AppFrame.tsx";
import { BannerHost, type BannerItem } from "./BannerHost.tsx";
import { createModuleRegistry } from "./module-registry.ts";
import { StaleActionButton } from "./StaleActionButton.tsx";

const START_MS = 1_765_375_320_000;
const INITIAL_AS_OF = "2026-12-10T14:02:00.000Z";

function ConnectionDemo() {
  const [nowMs, setNowMs] = useState(START_MS);
  const [conn, setConn] = useState<CoreConnectionState>(() =>
    reduceConnection(initialConnectionState(START_MS, INITIAL_AS_OF), {
      type: "welcome",
      protocolVersion: { major: 1, minor: 0 },
      nowMs: START_MS,
      nowIso: INITIAL_AS_OF,
    }),
  );
  const [asOf, setAsOf] = useState<string>(INITIAL_AS_OF);
  const [extraWarning, setExtraWarning] = useState(false);
  const [startCalls, setStartCalls] = useState(0);
  const [actionCalls, setActionCalls] = useState(0);
  const [announcement, setAnnouncement] = useState("");

  const stale = isConnectionStale(conn);
  const coreBanner = visibleCoreBanner(conn, nowMs);

  const [registry] = useState(() =>
    createModuleRegistry([
      {
        id: "demo-work",
        label: "任务",
        icon: "list-todo",
        order: 1,
        render: (ctx) => (
          <div
            className="flex flex-col gap-4 p-6"
            data-testid="connection-rows"
            data-stale={ctx.stale ? "true" : "false"}
          >
            <div className="bg-surface border-separator flex items-center justify-between rounded-lg border px-4 py-3">
              <div className="flex items-center gap-3">
                <span className="text-ui text-foreground">壳层基础变更</span>
                <StatusIndicator status="task.running" placement="label" since={START_MS - 5_000} />
              </div>
              <StaleActionButton
                label="接受"
                stale={ctx.stale}
                testId="fresh-action-accept"
                onPress={() => setActionCalls((n) => n + 1)}
              />
            </div>
          </div>
        ),
      },
    ]),
  );

  const drive = useCallback(
    (action: "drop" | "advance_500" | "advance_1000" | "disconnect" | "recover" | "add_warning" | "error_banner") => {
      if (action === "drop") {
        setConn((prev) => reduceConnection(prev, { type: "dropped", nowMs, nowIso: INITIAL_AS_OF }));
        return;
      }
      if (action === "advance_500") {
        setNowMs((ms) => ms + 500);
        return;
      }
      if (action === "advance_1000") {
        setNowMs((ms) => ms + 1_000);
        return;
      }
      if (action === "disconnect") {
        setConn((prev) =>
          reduceConnection(prev, {
            type: "reconnect_failed",
            cause: "no_listener",
            nowMs,
            nowIso: INITIAL_AS_OF,
          }),
        );
        setAnnouncement(labelOf("core.disconnected"));
        return;
      }
      if (action === "recover") {
        const nextAsOf = "2026-12-10T14:05:00.000Z";
        setAsOf(nextAsOf);
        setExtraWarning(false);
        setConn((prev) =>
          reduceConnection(prev, {
            type: "welcome",
            protocolVersion: { major: 1, minor: 0 },
            nowMs,
            nowIso: nextAsOf,
          }),
        );
        setAnnouncement("");
        return;
      }
      if (action === "add_warning") {
        setExtraWarning(true);
      }
    },
    [nowMs],
  );

  useEffect(() => {
    Reflect.set(window, "__TALKTALK_CONN__", { drive });
    return () => {
      Reflect.deleteProperty(window, "__TALKTALK_CONN__");
    };
  }, [drive]);

  const bannerItems: BannerItem[] = [];
  if (coreBanner !== null) {
    bannerItems.push({
      id: "core",
      status: coreBanner.status,
      since: coreBanner.sinceMs,
      ...(coreBanner.reason !== undefined ? { reason: coreBanner.reason } : {}),
      asOf,
      ...(coreBanner.canStart
        ? {
            action: {
              label: "启动",
              onPress: () => setStartCalls((n) => n + 1),
            },
          }
        : {}),
    });
  }
  if (extraWarning) {
    bannerItems.push({
      id: "bot-warn",
      status: "bot.model_unavailable",
      reason: "bot.model_unavailable.quota",
    });
  }

  return (
    <StatusNowProvider value={() => nowMs}>
      <div className="h-full" data-start-calls={startCalls} data-action-calls={actionCalls}>
        <AppFrame
          registry={registry}
          stale={stale}
          asOf={asOf}
          liveAnnouncement={announcement}
          banner={<BannerHost items={bannerItems} />}
          trailing={<StatusCapsule statuses={["task.waiting_approval", "task.running"]} counter="tasks" />}
        />
      </div>
    </StatusNowProvider>
  );
}

function focusOnMount(button: HTMLButtonElement | null) {
  button?.focus();
}

function ModuleDemo({ mode }: { readonly mode: string }) {
  const navigable = mode === "frame-navigate";
  const [request, setRequest] = useState<NavigationRequest>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!navigable) return undefined;
    Reflect.set(window, "__TALKTALK_FRAME_NAV__", {
      navigate(moduleId: NavigationRequest["moduleId"]) {
        setRequest((prev) => ({ moduleId, seq: (prev?.seq ?? 0) + 1 }));
      },
      rerender() {
        setRevision((n) => n + 1);
      },
    });
    return () => {
      Reflect.deleteProperty(window, "__TALKTALK_FRAME_NAV__");
    };
  }, [navigable]);

  const [logs] = useState<string[]>(() => []);
  const [registry] = useState(() => {
    const reg = createModuleRegistry([], (msg) => {
      logs.push(msg);
      console.error(msg);
    });
    if (mode === "one-module" || navigable) {
      reg.register({
        id: "demo-tasks",
        label: "任务",
        icon: "list-todo",
        order: 1,
        render: () => (
          <div className="flex flex-col gap-4 p-6" data-testid="pane-demo-tasks">
            {navigable && (
              <button type="button" ref={focusOnMount}>
                查看任务
              </button>
            )}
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
    <div
      className="h-full"
      data-refusal-log={logs.join("|")}
      data-navigation={navigable ? `${request?.seq ?? 0}:${revision}` : undefined}
    >
      <AppFrame registry={registry} navigate={request && { ...request }} />
    </div>
  );
}

/**
 * Dev/test-only harness for Playwright frame & connection tests (never bundled into release builds).
 */
export function FrameDemo({ mode }: { readonly mode: string }) {
  if (mode === "connection") return <ConnectionDemo />;
  return <ModuleDemo mode={mode} />;
}
