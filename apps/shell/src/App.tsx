import { Button } from "@heroui/react";
import { encodeUlid } from "@talktalk/protocol";
import { isTauri } from "@tauri-apps/api/core";
import { lazy, Suspense, useEffect, useState } from "react";

import { BannerHost, type BannerItem } from "./app/BannerHost.tsx";
import { AppFrame, createModuleRegistry } from "./app/index.ts";
import { ServiceActions } from "./app/ServiceActions.tsx";
import { createVisibleSubjectsRegistry } from "./app/visible-subjects.ts";
import { registerWorkSurfaces } from "./lanes/register.tsx";
import { createNotifications, type Notifications } from "./notifications/controller.ts";
import { NotificationOnboarding } from "./notifications/Notifications.tsx";
import { createTauriNotificationBridge, tauriNotifier } from "./notifications/tauri.ts";
import { labelOf, STATUS } from "./status/index.ts";
import { createShellChannelClient } from "./transport/channel.ts";
import {
  initialConnectionState,
  isConnectionStale,
  visibleCoreBanner,
  type CoreConnectionState,
} from "./transport/connection.ts";
import { createStartActionController, createTauriCoreControl } from "./transport/core-control.ts";
import { useDaemonBanner } from "./transport/daemon-banner.ts";

const DevStateCatalogue =
  import.meta.env.VITE_CATALOGUE === "1"
    ? lazy(async () => {
        const mod = await import("./status/StateCatalogue.tsx");
        return { default: mod.StateCatalogue };
      })
    : null;

const DevFrameDemo =
  import.meta.env.VITE_CATALOGUE === "1"
    ? lazy(async () => {
        const mod = await import("./app/FrameDemo.tsx");
        return { default: mod.FrameDemo };
      })
    : null;

const DevApprovalDemo =
  import.meta.env.VITE_CATALOGUE === "1"
    ? lazy(async () => {
        const mod = await import("./approval/ApprovalDemo.tsx");
        return { default: mod.ApprovalDemo };
      })
    : null;

const DevLanesDemo =
  import.meta.env.VITE_CATALOGUE === "1"
    ? lazy(async () => {
        const mod = await import("./lanes/LanesDemo.tsx");
        return { default: mod.LanesDemo };
      })
    : null;

const DevReviewDemo =
  import.meta.env.VITE_CATALOGUE === "1"
    ? lazy(async () => {
        const mod = await import("./review/ReviewDemo.tsx");
        return { default: mod.ReviewDemo };
      })
    : null;

const DevWorkSurfacesDemo =
  import.meta.env.VITE_CATALOGUE === "1"
    ? lazy(async () => {
        const mod = await import("./review/WorkSurfacesDemo.tsx");
        return { default: mod.WorkSurfacesDemo };
      })
    : null;

const DevWorkSurfacesFlow =
  import.meta.env.VITE_CATALOGUE === "1"
    ? lazy(async () => {
        const mod = await import("./lanes/WorkSurfacesFlowDemo.tsx");
        return { default: mod.WorkSurfacesFlowDemo };
      })
    : null;

function createLiveIds() {
  return {
    next(): string {
      const bytes = new Uint8Array(10);
      crypto.getRandomValues(bytes);
      return encodeUlid(Date.now(), bytes);
    },
  };
}

function createLiveChannelClient() {
  return createShellChannelClient({
    clock: {
      nowMs: () => Date.now(),
      now: () => new Date().toISOString(),
    },
    ids: createLiveIds(),
  });
}

// Opt-in product-bundle check before C16 assembles onboarding. The owner
// channel stays disconnected and the standard onboarding action owns the prompt.
function NotifierOnboardingCheck() {
  const [controller, setController] = useState<Notifications>();
  useEffect(() => {
    const notifications = createNotifications(
      createLiveChannelClient(),
      createVisibleSubjectsRegistry(),
      createTauriNotificationBridge(async () => {
        throw new Error("Settings are unavailable during onboarding");
      }),
      tauriNotifier,
    );
    let mounted = true;
    void notifications.ready.then(() => {
      if (mounted) setController(notifications);
      return undefined;
    });
    return () => {
      mounted = false;
      notifications.dispose();
    };
  }, []);
  return controller ? <NotificationOnboarding controller={controller} /> : null;
}

function LiveTauriShell() {
  const [client] = useState(createLiveChannelClient);
  const [registry] = useState(() => {
    const created = createModuleRegistry();
    registerWorkSurfaces(created, client);
    return created;
  });
  const [startController] = useState(() => createStartActionController(createTauriCoreControl()));
  const [conn, setConn] = useState<CoreConnectionState>(() => {
    const now = Date.now();
    return initialConnectionState(now, new Date(now).toISOString());
  });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [, setStartVersion] = useState(0);

  useEffect(() => {
    const unsubStart = startController.subscribe(() => setStartVersion((v) => v + 1));
    const unsubConn = client.onConnection((next) => {
      setConn(next);
      setNowMs(Date.now());
    });
    void client.connect().catch(() => {
      // Host emits disconnected state via the downstream channel when no core listens.
    });
    return () => {
      unsubConn();
      unsubStart();
      void client.close();
    };
  }, [client, startController]);

  useEffect(() => {
    if (conn.status !== "core.reconnecting" && !conn.awaitingSnapshots) return undefined;
    const delayMs = STATUS["core.reconnecting"].showAfterMs ?? 1_000;
    const waitMs = Math.max(0, conn.sinceMs + delayMs - nowMs);
    if (waitMs === 0) return undefined;
    const timer = setTimeout(() => setNowMs(Date.now()), waitMs + 16);
    return () => clearTimeout(timer);
  }, [conn, nowMs]);

  const stale = isConnectionStale(conn);
  const { message: daemonNote, repair, setNotice } = useDaemonBanner(conn.status === "core.disconnected");
  const [needsRepair, setNeedsRepair] = useState(false);
  const offerRepair = repair || needsRepair;
  const start = () => {
    void startController.trigger(offerRepair).then((outcome) => {
      if (outcome) setNeedsRepair(!outcome.ok && outcome.kind === "repair");
      return undefined;
    });
  };
  const coreBanner = visibleCoreBanner(conn, nowMs);
  const startState = startController.getState();

  const bannerItems: BannerItem[] = [];
  if (coreBanner !== null) {
    bannerItems.push({
      id: "core",
      status: coreBanner.status,
      since: coreBanner.sinceMs,
      ...(coreBanner.reason !== undefined ? { reason: coreBanner.reason } : {}),
      ...(conn.staleSince !== null ? { asOf: conn.staleSince } : {}),
      detailNote: daemonNote ?? startState.error,
      ...(offerRepair || coreBanner.canStart
        ? {
            action: {
              label: offerRepair ? "修复并启动" : "启动",
              busy: startState.busy,
              inactive: startState.inactive,
              inactiveReason: startState.inactiveReason,
              onPress: start,
            },
          }
        : {}),
    });
  }

  const liveAnnouncement = conn.status === "core.disconnected" ? labelOf("core.disconnected") : "";

  return (
    <AppFrame
      registry={registry}
      stale={stale}
      asOf={conn.staleSince}
      liveAnnouncement={liveAnnouncement}
      trailing={<ServiceActions notify={setNotice} />}
      banner={
        coreBanner === null && daemonNote ? (
          <output className="shell-banner text-ui">
            {daemonNote}
            {offerRepair && (
              <Button size="sm" variant="tertiary" isPending={startState.busy} onPress={start}>
                修复并启动
              </Button>
            )}
          </output>
        ) : (
          <BannerHost items={bannerItems} />
        )
      }
    />
  );
}

export function App() {
  const [registry] = useState(() => createModuleRegistry());

  useEffect(() => {
    document.documentElement.dataset["ready"] = "true";
  }, []);

  if (import.meta.env.VITE_CATALOGUE === "1") {
    if (DevStateCatalogue !== null && window.location.pathname === "/states") {
      return (
        <div className="bg-background text-foreground min-h-screen">
          <Suspense fallback={null}>
            <DevStateCatalogue />
          </Suspense>
        </div>
      );
    }

    const demo = new URLSearchParams(window.location.search).get("demo");
    if (DevApprovalDemo !== null && demo !== null && demo.startsWith("approval-")) {
      return (
        <Suspense fallback={null}>
          <DevApprovalDemo mode={demo} />
        </Suspense>
      );
    }
    if (DevLanesDemo !== null && demo !== null && (demo === "lanes-board" || demo === "lanes-detail")) {
      return (
        <Suspense fallback={null}>
          <DevLanesDemo mode={demo} />
        </Suspense>
      );
    }
    if (DevWorkSurfacesFlow !== null && demo === "work-surfaces-flow") {
      return (
        <Suspense fallback={null}>
          <DevWorkSurfacesFlow />
        </Suspense>
      );
    }
    if (DevWorkSurfacesDemo !== null && demo === "surface") {
      return (
        <Suspense fallback={null}>
          <DevWorkSurfacesDemo />
        </Suspense>
      );
    }
    if (DevReviewDemo !== null && demo !== null && demo.startsWith("review-")) {
      return (
        <Suspense fallback={null}>
          <DevReviewDemo mode={demo} />
        </Suspense>
      );
    }
    if (DevFrameDemo !== null && demo !== null) {
      return (
        <Suspense fallback={null}>
          <DevFrameDemo mode={demo} />
        </Suspense>
      );
    }
  }

  if (isTauri()) {
    if (import.meta.env["VITE_NOTIFIER_ONBOARDING"] === "1") return <NotifierOnboardingCheck />;
    return <LiveTauriShell />;
  }

  return <AppFrame registry={registry} />;
}
