import type { NotificationPermission, PermissionSource } from "../poster.ts";
let sourceNumber = 0;
export function fakePermission(
  value: NotificationPermission = "authorized",
): PermissionSource & { set(value: NotificationPermission): void } {
  let current = { value, revision: 1, epoch: `fake-source-${++sourceNumber}` };
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next) {
      current = { ...current, value: next, revision: current.revision + 1 };
      for (const listener of listeners) listener();
    },
  };
}
