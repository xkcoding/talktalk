import type { Infer, Presence, Row } from "@talktalk/protocol";

import type { VisibleSubjectsRegistry } from "../app/visible-subjects.ts";
import type { ShellChannelClient } from "../transport/channel.ts";

type Permission = Extract<Row, { entity: "settings" }>["notificationPermission"];
export interface NotifierRequestPort {
  request(): Promise<Permission>;
}
export interface NotificationBridge {
  isFocused(): Promise<boolean>;
  onFocusChanged(listener: (focused: boolean) => void): Promise<() => void>;
  sendPresence(frame: Infer<typeof Presence>): Promise<void>;
  setBadgeLabel(label: string | undefined): Promise<void>;
  openNotificationSettings(): Promise<void>;
}
export interface NotificationState {
  readonly permission: Permission;
  readonly badge: string | undefined;
  readonly stale: boolean;
  readonly requesting: boolean;
  readonly error: string | undefined;
}

type Schedule = (ms: number, run: () => void) => () => void;
const scheduleTimer: Schedule = (ms, run) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};
type Client = Pick<ShellChannelClient, "isStale" | "onConnection" | "subscribeTopics">;
export function createNotifications(
  client: Client,
  visible: VisibleSubjectsRegistry,
  bridge: NotificationBridge,
  notifier: NotifierRequestPort,
  schedule: Schedule = scheduleTimer,
) {
  let state: NotificationState = {
    permission: "unknown",
    badge: undefined,
    stale: client.isStale(),
    requesting: false,
    error: undefined,
  };
  const listeners = new Set<() => void>();
  let disposed = false,
    epoch = 0,
    focusVersion = 0,
    request: Promise<void> | undefined;
  let cancelPresence: (() => void) | undefined;
  let traffic = Promise.resolve(),
    unlistenFocus: (() => void) | undefined;
  const publish = (patch: Partial<NotificationState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const enqueue = (action: () => Promise<void>) => {
    traffic = traffic
      .then(async () => {
        if (!disposed) await action();
        return undefined;
      })
      .catch(() => publish({ error: "通知状态未能同步，请重试。" }));
  };
  const presence = () => {
    if (disposed || client.isStale()) return;
    const current = visible.getSnapshot(),
      connectionEpoch = epoch;
    // The wire permits 64 subjects. Overflow errs toward posting for the unreported subjects.
    const frame = { type: "presence" as const, focused: current.focused, visible: current.visible.slice(0, 64) };
    enqueue(async () => {
      if (connectionEpoch !== epoch || client.isStale()) return;
      cancelPresence?.();
      try {
        await bridge.sendPresence(frame);
        if (!disposed) cancelPresence = schedule(10_000, presence);
      } catch {
        if (!disposed) cancelPresence = schedule(1000, presence);
        publish({ error: "通知状态未能同步，请重试。" });
      }
    });
  };
  visible.setFocused(false);
  const subscription = client.subscribeTopics(["attention", "settings"]);
  const sync = () => {
    const snapshot = subscription.getState();
    if (client.isStale() || !snapshot.hasSnapshot) return;
    for (const row of snapshot.rows.values()) {
      if (row.entity === "settings") publish({ permission: row.notificationPermission });
      if (row.entity === "counter" && row.id === "needs_you") {
        const badge = row.value > 99 ? "99+" : row.value === 0 ? undefined : String(row.value);
        if (badge !== state.badge) {
          publish({ badge });
          enqueue(() => bridge.setBadgeLabel(badge));
        }
      }
    }
  };
  const unsubscribe = subscription.subscribe(sync);
  const visibility = visible.subscribe(presence);
  const connection = client.onConnection(() => {
    epoch += 1;
    publish({ stale: client.isStale() });
    if (!client.isStale()) {
      sync();
      presence();
    }
  });
  const ready = (async () => {
    unlistenFocus = await bridge.onFocusChanged((focused) => {
      focusVersion += 1;
      if (!disposed) visible.setFocused(focused);
    });
    if (disposed) {
      unlistenFocus();
      return;
    }
    const version = focusVersion;
    const focused = await bridge.isFocused();
    if (!disposed && version === focusVersion) visible.setFocused(focused);
    if (!disposed) {
      sync();
      presence();
    }
  })().catch(() => publish({ error: "无法读取窗口状态。" }));

  return {
    ready,
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async idle() {
      await ready;
      await traffic;
    },
    requestPermission(): Promise<void> {
      if (disposed) return Promise.resolve();
      if (request) return request;
      publish({ requesting: true, error: undefined });
      request = notifier
        .request()
        .then((permission) => publish({ permission }))
        .catch(() => publish({ error: "通知授权未完成，请重试。" }))
        .finally(() => {
          request = undefined;
          publish({ requesting: false });
        });
      return request;
    },
    openSettings() {
      enqueue(() => bridge.openNotificationSettings());
    },
    dispose() {
      disposed = true;
      cancelPresence?.();
      epoch += 1;
      unsubscribe();
      subscription.unsubscribe();
      visibility();
      connection();
      unlistenFocus?.();
      listeners.clear();
    },
  };
}
export type Notifications = ReturnType<typeof createNotifications>;
