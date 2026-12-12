import { Button } from "@heroui/react";
import { useSyncExternalStore } from "react";

import type { Notifications } from "./controller.ts";

function useNotifications(controller: Notifications) {
  return useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    controller.getSnapshot,
    controller.getSnapshot,
  );
}
/** Fits C4 AppFrame's banner slot; permission is a settings field, not a fabricated domain state. */
export function NotificationPermissionBanner({ controller }: { readonly controller: Notifications }) {
  const state = useNotifications(controller);
  if (state.permission !== "denied" && state.permission !== "not_determined") return null;
  return (
    <output className="shell-banner text-ui" aria-label="通知权限">
      <span>通知尚未开启</span>
      <Button size="sm" variant="tertiary" className="ml-auto" onPress={() => controller.openSettings()}>
        打开通知设置
      </Button>
      {state.error ? <span className="text-caption text-muted">{state.error}</span> : null}
    </output>
  );
}
export function NotificationOnboarding({ controller }: { readonly controller: Notifications }) {
  const state = useNotifications(controller);
  return (
    <section className="flex flex-col gap-3 p-4" aria-labelledby="notification-onboarding-title">
      <h2 id="notification-onboarding-title" className="text-title">
        需要你时，及时通知
      </h2>
      <p className="text-ui text-muted">有决定需要你处理，或结果准备好时，躬行会通知你。</p>
      <Button
        variant="primary"
        isPending={state.requesting}
        onPress={() => {
          void controller.requestPermission();
        }}
      >
        开启通知
      </Button>
      {state.error ? (
        <p role="alert" className="text-caption">
          {state.error}
        </p>
      ) : null}
    </section>
  );
}
