import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

import type { NotificationBridge, NotifierRequestPort } from "./controller.ts";

export const tauriNotifier: NotifierRequestPort = {
  request: () => invoke("notifier_request"),
};

interface NativeWindow {
  isFocused(): Promise<boolean>;
  onFocusChanged(listener: (event: { readonly payload: boolean }) => void): Promise<() => void>;
  setBadgeLabel(label?: string): Promise<void>;
}
interface NativeBridge {
  readonly window: NativeWindow;
  readonly send: (
    command: string,
    args: { readonly frame: Parameters<NotificationBridge["sendPresence"]>[0] },
  ) => Promise<void>;
}
/** C16 supplies its native settings opener; C15 supplies NotifierRequestPort separately. */
export function createTauriNotificationBridge(
  openExternal: (url: string) => Promise<void>,
  native?: NativeBridge,
): NotificationBridge {
  const window = native?.window ?? getCurrentWindow();
  const send = native?.send ?? invoke;
  return {
    isFocused: () => window.isFocused(),
    onFocusChanged: (listener) => window.onFocusChanged(({ payload }) => listener(payload)),
    sendPresence: (frame) => send("channel_command", { frame }),
    setBadgeLabel: (label) => window.setBadgeLabel(label),
    openNotificationSettings: () =>
      openExternal("x-apple.systempreferences:com.apple.Notifications-Settings.extension"),
  };
}
