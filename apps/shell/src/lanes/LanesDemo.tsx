import { newId } from "@talktalk/protocol";

import { StatusNowProvider } from "../status/index.ts";
import type { TaskBoardItem, TaskProjectionRow } from "./board-model.ts";
import { LanesBoard } from "./LanesBoard.tsx";

const DEMO_NOW_ISO = "2026-12-10T14:32:00.000Z";
const DEMO_NOW_MS = Date.parse(DEMO_NOW_ISO);

function fixedId<K extends "task" | "repo" | "agent" | "attempt">(prefix: K, n: number) {
  return newId(prefix, { next: () => `01ARZ3NDEKTSV4RRFFQ69G${String(n).padStart(4, "0")}` });
}

function makeDemoTask(
  n: number,
  state: TaskProjectionRow["state"],
  changeId: string,
  since: string,
  extra: {
    readonly reason?: TaskProjectionRow["reason"];
    readonly note?: string;
    readonly pendingApproval?: TaskBoardItem["pendingApproval"];
    readonly questionText?: string;
    readonly endedAt?: string;
  } = {},
): TaskBoardItem {
  return {
    task: {
      entity: "task",
      id: fixedId("task", n),
      version: 1,
      asOf: DEMO_NOW_ISO,
      state,
      since,
      ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
      kind: "change",
      repoId: fixedId("repo", 1),
      changeId,
      title: changeId,
      instanceId: fixedId("agent", 1),
      attemptId: fixedId("attempt", n),
      generation: 1,
      fixRounds: { used: 0, max: 2 },
      coverageGaps: [],
      reviewItemsOpen: 0,
    },
    repoLabel: "talktalk",
    agentName: "Codex",
    ...(extra.note !== undefined ? { note: extra.note } : {}),
    ...(extra.pendingApproval !== undefined ? { pendingApproval: extra.pendingApproval } : {}),
    ...(extra.questionText !== undefined ? { questionText: extra.questionText } : {}),
    ...(extra.endedAt !== undefined ? { endedAt: extra.endedAt } : {}),
  };
}

const DEMO_ITEMS: readonly TaskBoardItem[] = [
  makeDemoTask(1, "waiting_approval", "add-approval-relay", "2026-12-10T14:28:00.000Z", {
    pendingApproval: { command: "$ git push origin change/add-approval-relay", risk: "external" },
  }),
  makeDemoTask(2, "blocked", "owner-socket-protocol", "2026-12-10T14:10:00.000Z", {
    reason: "owner_input",
    questionText: "是否沿用现有帧头字段？",
  }),
  makeDemoTask(3, "awaiting_review", "shell-lanes-approvals", "2026-12-10T14:23:00.000Z", {
    note: "自动修复 1/2 轮",
  }),
  makeDemoTask(4, "running", "lane-sandbox-profile", "2026-12-10T14:20:00.000Z", {
    note: "第 4/7 项任务",
  }),
  makeDemoTask(5, "queued", "notify-when-shell-closed", "2026-12-10T14:31:00.000Z"),
  makeDemoTask(6, "failed", "verify-evidence-bundle", "2026-12-10T13:50:00.000Z", {
    reason: "tests",
    endedAt: "14:05",
  }),
  makeDemoTask(7, "done", "protocol-states-and-wire", "2026-12-10T12:15:00.000Z", {
    endedAt: "13:10",
  }),
];

/** Dev/test-only harness for Playwright lanes board accessibility & baseline checks. */
export function LanesDemo() {
  const params = new URLSearchParams(window.location.search);
  const state = params.get("state") ?? "ready";
  const items =
    state === "first-use" ? [] : state === "empty" ? DEMO_ITEMS.filter((i) => i.task.state === "done") : DEMO_ITEMS;
  return (
    <StatusNowProvider value={() => DEMO_NOW_MS}>
      <LanesBoard
        items={items}
        stale={state === "offline"}
        loading={state === "loading"}
        error={
          state === "error"
            ? {
                message: "无法读取任务列表：核心返回 SQLITE_BUSY。",
                nextStep: "任务仍在后台运行，可以现在重试读取。",
              }
            : null
        }
        onDispatch={() => undefined}
        onOpenTask={() => undefined}
        onRetryTask={() => undefined}
        onRetryLoad={() => undefined}
      />
    </StatusNowProvider>
  );
}
