import type { EntityId } from "@talktalk/protocol";

export interface VisibleSubject {
  readonly entity: EntityId;
  readonly id: string;
}

export interface VisibleSubjectsSnapshot {
  readonly focused: boolean;
  readonly visible: readonly VisibleSubject[];
}

export interface VisibleSubjectsStore {
  getSnapshot(): VisibleSubjectsSnapshot;
  subscribe(listener: () => void): () => void;
}

export interface VisibleSubjectsRegistry extends VisibleSubjectsStore {
  /**
   * Register subjects currently shown by one pane/registration handle.
   * Returns a release function (call on unmount); calling it again is a no-op.
   */
  registerVisibleItems(items: readonly VisibleSubject[]): () => void;
  setFocused(focused: boolean): void;
}

function subjectKey(item: VisibleSubject): string {
  return `${item.entity}/${item.id}`;
}

function sameSubjects(a: readonly VisibleSubject[], b: readonly VisibleSubject[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left === undefined || right === undefined || left.entity !== right.entity || left.id !== right.id) {
      return false;
    }
  }
  return true;
}

export function createVisibleSubjectsRegistry(initialFocused = true): VisibleSubjectsRegistry {
  let nextHandle = 1;
  let focused = initialFocused;
  const registrations = new Map<number, readonly VisibleSubject[]>();
  const listeners = new Set<() => void>();
  let snapshot: VisibleSubjectsSnapshot = { focused, visible: [] };

  function computeVisible(): readonly VisibleSubject[] {
    const unique = new Map<string, VisibleSubject>();
    for (const items of registrations.values()) {
      for (const item of items) {
        const key = subjectKey(item);
        if (!unique.has(key)) {
          unique.set(key, { entity: item.entity, id: item.id });
        }
      }
    }
    return [...unique.values()].toSorted((a, b) => subjectKey(a).localeCompare(subjectKey(b)));
  }

  function updateAndNotify(): void {
    const nextVisible = computeVisible();
    if (snapshot.focused === focused && sameSubjects(snapshot.visible, nextVisible)) {
      return;
    }
    snapshot = { focused, visible: nextVisible };
    for (const listener of listeners) listener();
  }

  return {
    getSnapshot() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    registerVisibleItems(items) {
      const handle = nextHandle;
      nextHandle += 1;
      registrations.set(handle, [...items]);
      updateAndNotify();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        registrations.delete(handle);
        updateAndNotify();
      };
    },
    setFocused(nextFocused) {
      if (focused === nextFocused) return;
      focused = nextFocused;
      updateAndNotify();
    },
  };
}
