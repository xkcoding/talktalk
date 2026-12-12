import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  ALL_TASK_STATES,
  groupBoardTasks,
  LanesBoard,
  middleTruncateParts,
  orderBoardTasks,
  type TaskProjectionRow,
  type TaskStateKey,
} from "../../src/lanes/index.ts";
import { labelOf, REASONS, StatusNowProvider } from "../../src/status/index.ts";
import { LANES_NOW_MS, makeTaskBoardItem } from "./fixtures.ts";

const originalTz = process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeAll(() => {
  process.env["TZ"] = "UTC";
});
afterAll(() => {
  process.env["TZ"] = originalTz;
});

describe("LanesBoard ordering, aggregation, truncation, absolute times, and no refresh control", () => {
  test.each<readonly [TaskStateKey, TaskProjectionRow["reason"], "needs" | "active" | "queued" | "ended"]>([
    ["waiting_approval", undefined, "needs"],
    ["blocked", "owner_input", "needs"],
    ["awaiting_review", undefined, "needs"],
    ["awaiting_merge", undefined, "needs"],
    ["outcome_unknown", "lost_contact", "needs"],
    ["blocked", "dependency", "active"],
    ["running", undefined, "active"],
    ["verifying", undefined, "active"],
    ["finalizing", undefined, "active"],
    ["queued", undefined, "queued"],
    ["done", undefined, "ended"],
    ["failed", "tests", "ended"],
    ["cancelled", undefined, "ended"],
  ])("task state %s (reason %s) lands in group %s", (state, reason, expectedGroup) => {
    const item = makeTaskBoardItem({ state, ...(reason !== undefined ? { reason } : {}) });
    const groups = groupBoardTasks([item]);
    expect(groups[expectedGroup]).toHaveLength(1);
  });

  test("covers all 12 task states and orders needs_owner -> active -> queued -> ended", () => {
    expect(ALL_TASK_STATES).toHaveLength(12);
    const items = [
      makeTaskBoardItem({ state: "done", changeId: "task-done" }),
      makeTaskBoardItem({ state: "queued", changeId: "task-queued" }),
      makeTaskBoardItem({ state: "running", changeId: "task-running" }),
      makeTaskBoardItem({ state: "awaiting_review", changeId: "task-review" }),
      makeTaskBoardItem({ state: "waiting_approval", changeId: "task-approval" }),
      makeTaskBoardItem({ state: "cancelled", changeId: "task-cancelled" }),
      makeTaskBoardItem({ state: "failed", reason: "tests", changeId: "task-failed" }),
    ];

    const ordered = orderBoardTasks(items).map((it) => it.task.changeId);
    expect(ordered.indexOf("task-approval")).toBeLessThan(ordered.indexOf("task-review"));
    expect(ordered.indexOf("task-review")).toBeLessThan(ordered.indexOf("task-running"));
    expect(ordered.indexOf("task-running")).toBeLessThan(ordered.indexOf("task-queued"));
    expect(ordered.indexOf("task-queued")).toBeLessThan(ordered.indexOf("task-failed"));
    expect(ordered.indexOf("task-queued")).toBeLessThan(ordered.indexOf("task-done"));
    expect(ordered.indexOf("task-queued")).toBeLessThan(ordered.indexOf("task-cancelled"));
  });

  test("renders title capsule with highest-priority live kind, failed reason, middle truncation, absolute time, and zero refresh controls", () => {
    const longChangeId = "very-long-openspec-change-identifier-for-approval-relay";
    const parts = middleTruncateParts(longChangeId);
    expect(parts.head.length).toBeGreaterThan(0);
    expect(parts.tail.length).toBeGreaterThan(0);
    expect(parts.head + parts.tail).toBe(longChangeId);

    const items = [
      makeTaskBoardItem({ state: "awaiting_review", changeId: "review-one", since: "2026-12-10T14:23:00.000Z" }),
      makeTaskBoardItem({ state: "running", changeId: "running-one", since: "2026-12-10T14:20:00.000Z" }),
      makeTaskBoardItem({ state: "queued", changeId: "queued-one", since: "2026-12-10T14:31:00.000Z" }),
      makeTaskBoardItem({
        state: "failed",
        reason: "tests",
        changeId: longChangeId,
        since: "2026-12-10T13:50:00.000Z",
        endedAt: "14:05",
      }),
    ];

    const html = renderToStaticMarkup(
      createElement(StatusNowProvider, { value: () => LANES_NOW_MS }, createElement(LanesBoard, { items })),
    );

    // Title capsule aggregates the 3 live tasks and picks awaiting_review (highest priority).
    expect(html).toContain('data-testid="lanes-title-capsule"');
    expect(html).toContain("3 个任务");
    expect(html).toContain('data-status="task.awaiting_review"');

    // Failed row carries registry word, reason text, full changeId in title/aria-label, and absolute time.
    expect(html).toContain(labelOf("task.failed"));
    expect(html).toContain(REASONS["task.failed.tests"]);
    expect(html).toContain(`title="${longChangeId}"`);
    expect(html).toContain(`aria-label="${longChangeId}"`);
    expect(html).toContain("14:05");

    // No refresh or poll wording anywhere.
    expect(html).not.toMatch(/刷新|重新加载|检查进度|refresh|reload/iu);
  });
});
