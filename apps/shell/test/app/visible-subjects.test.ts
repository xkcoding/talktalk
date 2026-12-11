import { describe, expect, test } from "bun:test";

import { createVisibleSubjectsRegistry } from "../../src/app/visible-subjects.ts";

describe("visible subjects registry", () => {
  test("reports an empty set initially when nothing is registered", () => {
    const registry = createVisibleSubjectsRegistry(true);
    expect(registry.getSnapshot()).toEqual({ focused: true, visible: [] });
  });

  test("notifies subscribers on register and unmount release without affecting other panes", () => {
    const registry = createVisibleSubjectsRegistry(true);
    const seen: ReturnType<typeof registry.getSnapshot>[] = [];
    const unsub = registry.subscribe(() => seen.push(registry.getSnapshot()));

    const releaseA = registry.registerVisibleItems([{ entity: "approval", id: "approval_A" }]);
    const releaseB = registry.registerVisibleItems([{ entity: "task", id: "task_B" }]);

    expect(registry.getSnapshot().visible).toEqual([
      { entity: "approval", id: "approval_A" },
      { entity: "task", id: "task_B" },
    ]);

    releaseA();
    // Releasing twice is idempotent and does not notify again.
    releaseA();
    expect(registry.getSnapshot().visible).toEqual([{ entity: "task", id: "task_B" }]);

    releaseB();
    expect(registry.getSnapshot().visible).toEqual([]);
    expect(seen.map((s) => s.visible.length)).toEqual([1, 2, 1, 0]);
    unsub();
  });

  test("preserves overlapping subjects across panes until the last pane unmounts", () => {
    const registry = createVisibleSubjectsRegistry(true);
    const releasePane1 = registry.registerVisibleItems([
      { entity: "approval", id: "approval_shared" },
      { entity: "task", id: "task_1" },
    ]);
    const releasePane2 = registry.registerVisibleItems([
      { entity: "approval", id: "approval_shared" },
      { entity: "question", id: "question_2" },
    ]);

    expect(registry.getSnapshot().visible).toEqual([
      { entity: "approval", id: "approval_shared" },
      { entity: "question", id: "question_2" },
      { entity: "task", id: "task_1" },
    ]);

    releasePane1();
    expect(registry.getSnapshot().visible).toEqual([
      { entity: "approval", id: "approval_shared" },
      { entity: "question", id: "question_2" },
    ]);

    releasePane2();
    expect(registry.getSnapshot().visible).toEqual([]);
  });

  test("tracks window focus changes without mutating visible subjects", () => {
    const registry = createVisibleSubjectsRegistry(true);
    let notifications = 0;
    registry.subscribe(() => {
      notifications += 1;
    });

    registry.setFocused(true);
    expect(notifications).toBe(0);

    registry.setFocused(false);
    expect(notifications).toBe(1);
    expect(registry.getSnapshot()).toEqual({ focused: false, visible: [] });

    registry.setFocused(true);
    expect(notifications).toBe(2);
    expect(registry.getSnapshot().focused).toBe(true);
  });
});
