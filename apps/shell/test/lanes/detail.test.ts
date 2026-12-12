import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { newId, type TaskId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { LaneDetail, type StepProjectionRow } from "../../src/lanes/index.ts";
import { labelOf, LONG_TASK_MS, StatusNowProvider } from "../../src/status/index.ts";
import { makeApprovalProjection } from "../approval/fixtures.ts";
import { LANES_NOW_ISO, LANES_NOW_MS, makeTaskBoardItem } from "./fixtures.ts";

const originalTz = process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeAll(() => {
  process.env["TZ"] = "UTC";
});
afterAll(() => {
  process.env["TZ"] = originalTz;
});

function makeStep(
  ordinal: number,
  state: StepProjectionRow["state"],
  title: string,
  since: string,
  taskId: TaskId,
  attemptId: StepProjectionRow["attemptId"],
): StepProjectionRow {
  return {
    entity: "step",
    id: newId("step", { next: () => `01ARZ3NDEKTSV4RRFFQ72S${String(ordinal).padStart(4, "0")}` }),
    version: 1,
    asOf: LANES_NOW_ISO,
    state,
    since,
    taskId,
    attemptId,
    generation: 1,
    ordinal,
    title,
  };
}

describe("LaneDetail timeline: steps, fix rounds, 60 s freeze, stop control, open lane, cancel", () => {
  test("renders ordered steps, fix round counter (1/2) while task stays running, and failed -> fixed transition", () => {
    const item = makeTaskBoardItem({
      state: "running",
      fixRounds: { used: 1, max: 2 },
      branch: "change/lane-sandbox-profile",
    });
    const steps = [
      makeStep(2, "fixed", "运行单元测试", "2026-12-10T14:24:00.000Z", item.task.id, item.task.attemptId),
      makeStep(1, "done", "生成沙箱配置", "2026-12-10T14:20:00.000Z", item.task.id, item.task.attemptId),
    ];

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => LANES_NOW_MS },
        createElement(LaneDetail, {
          task: item.task,
          repoLabel: "talktalk",
          agentName: "Codex",
          steps,
          nowMs: LANES_NOW_MS,
          onOpenLane: () => undefined,
          onCancelTask: () => undefined,
        }),
      ),
    );

    expect(html.indexOf("生成沙箱配置")).toBeLessThan(html.indexOf("运行单元测试"));
    expect(html).toContain('data-testid="step-fixed-transition"');
    expect(html).toContain(labelOf("step.failed"));
    expect(html).toContain(labelOf("step.fixed"));
    expect(html).toContain("自动修复 1/2 轮");
    expect(html).toContain(labelOf("task.running"));
    expect(html).toContain('data-testid="lane-open-terminal"');
    expect(html).toContain("打开终端");
    // No embedded terminal surface exists.
    expect(html).not.toContain("xterm");
  });

  test("freezes spinner after 60 s, shows minute-granularity elapsed time, and shows stop control", () => {
    const item = makeTaskBoardItem({ state: "running" });
    const sinceIso = "2026-12-10T14:30:00.000Z";
    expect(LANES_NOW_MS - Date.parse(sinceIso)).toBeGreaterThanOrEqual(LONG_TASK_MS);
    const steps = [makeStep(1, "running", "执行全量验证", sinceIso, item.task.id, item.task.attemptId)];

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => LANES_NOW_MS },
        createElement(LaneDetail, {
          task: item.task,
          repoLabel: "talktalk",
          agentName: "Codex",
          steps,
          nowMs: LANES_NOW_MS,
          onCancelTask: () => undefined,
        }),
      ),
    );

    expect(html).toContain("2 分");
    expect(html).toContain('data-testid="step-long-wait-stop"');
    expect(html).toContain("停止");
  });

  test("cancel control becomes busy while cancelling, and committed cancel shows superseded approval", () => {
    const runningItem = makeTaskBoardItem({ state: "running" });
    const busyHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => LANES_NOW_MS },
        createElement(LaneDetail, {
          task: runningItem.task,
          repoLabel: "talktalk",
          agentName: "Codex",
          steps: [],
          cancelBusy: true,
          onCancelTask: () => undefined,
        }),
      ),
    );
    expect(busyHtml).toMatch(/data-busy="true" data-testid="lane-cancel-task"/);

    const cancelledItem = makeTaskBoardItem({ state: "cancelled" });
    const supersededApproval = makeApprovalProjection({ state: "superseded", reason: "task_ended" });
    const cancelledHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => LANES_NOW_MS },
        createElement(LaneDetail, {
          task: cancelledItem.task,
          repoLabel: "talktalk",
          agentName: "Codex",
          steps: [],
          approvals: [supersededApproval],
        }),
      ),
    );
    expect(cancelledHtml).toContain(labelOf("task.cancelled"));
    expect(cancelledHtml).toContain('data-testid="approval-superseded"');
    expect(cancelledHtml).toContain('inert=""');
    expect(cancelledHtml).not.toContain('data-testid="lane-cancel-task"');
  });
});
