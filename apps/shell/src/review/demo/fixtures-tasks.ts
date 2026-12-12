import { newId } from "@talktalk/protocol";

import type { StepProjectionRow, TaskProjectionRow } from "../../lanes/index.ts";

export const DEMO_NOW_ISO = "2026-12-10T14:32:00.000Z";
export const DEMO_NOW_MS = Date.parse(DEMO_NOW_ISO);

export const REPO_ID = newId("repo", { next: () => "01ARZ3NDEKTSV4RRFFQ69G9R01" });
export const REPO_ID_2 = newId("repo", { next: () => "01ARZ3NDEKTSV4RRFFQ69G9R02" });
export const TEMPLATE_ID = newId("template", { next: () => "01ARZ3NDEKTSV4RRFFQ69G9T01" });
export const TEMPLATE_ID_2 = newId("template", { next: () => "01ARZ3NDEKTSV4RRFFQ69G9T02" });
export const AGENT_ID = newId("agent", { next: () => "01ARZ3NDEKTSV4RRFFQ69G9A01" });
export const ATTEMPT_ID = newId("attempt", { next: () => "01ARZ3NDEKTSV4RRFFQ69G9P01" });

function makeTask(
  idBody: string,
  state: TaskProjectionRow["state"],
  changeId: string,
  reason?: TaskProjectionRow["reason"],
): TaskProjectionRow {
  return {
    entity: "task",
    id: newId("task", { next: () => idBody }),
    version: 1,
    asOf: DEMO_NOW_ISO,
    state,
    since: "2026-12-10T14:20:00.000Z",
    ...(reason !== undefined ? { reason } : {}),
    kind: "change",
    repoId: REPO_ID,
    changeId,
    title: changeId,
    instanceId: AGENT_ID,
    attemptId: ATTEMPT_ID,
    generation: 1,
    fixRounds: { used: 1, max: 2 },
    branch: `change/${changeId}`,
    worktreePath: `/Users/owner/worktrees/${changeId}`,
    coverageGaps: [],
    reviewItemsOpen: state === "awaiting_review" ? 2 : 0,
  };
}

export const DEMO_TASKS = {
  review: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K01", "awaiting_review", "add-approval-relay"),
  running: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K02", "running", "owner-socket"),
  verifying: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K03", "verifying", "add-approval-relay"),
  finalizing: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K04", "finalizing", "add-approval-relay"),
  mergeConflict: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K05", "blocked", "add-approval-relay", "merge_conflict"),
  awaitingMerge: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K06", "awaiting_merge", "add-approval-relay"),
  ciFailed: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K07", "awaiting_merge", "add-approval-relay", "ci_failed"),
  done: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K08", "done", "add-approval-relay"),
  failedTests: {
    ...makeTask("01ARZ3NDEKTSV4RRFFQ69G9K09", "failed", "add-approval-relay", "tests"),
    fixRounds: { used: 2, max: 2 },
  },
  unknownLost: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K10", "outcome_unknown", "keychain-ffi", "lost_contact"),
  unknownHost: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K12", "outcome_unknown", "keychain-ffi", "lane_host_lost"),
  unknownArchive: makeTask(
    "01ARZ3NDEKTSV4RRFFQ69G9K11",
    "outcome_unknown",
    "credentials-keychain",
    "archive_unconfirmed",
  ),
  question: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K13", "blocked", "owner-socket", "owner_input"),
  approval: makeTask("01ARZ3NDEKTSV4RRFFQ69G9K14", "waiting_approval", "owner-socket"),
} as const;

function makeStep(
  idBody: string,
  ordinal: number,
  state: StepProjectionRow["state"],
  since: string,
  title: string,
  detail?: string,
): StepProjectionRow {
  return {
    entity: "step",
    id: newId("step", { next: () => idBody }),
    version: 1,
    asOf: DEMO_NOW_ISO,
    state,
    since,
    taskId: DEMO_TASKS.running.id,
    attemptId: ATTEMPT_ID,
    generation: 1,
    ordinal,
    title,
    ...(detail !== undefined ? { detail } : {}),
  };
}

export const DEMO_STEPS: readonly StepProjectionRow[] = [
  makeStep("01ARZ3NDEKTSV4RRFFQ69G9S01", 1, "done", "2026-12-10T14:21:00.000Z", "实现套接字帧头解析"),
  makeStep(
    "01ARZ3NDEKTSV4RRFFQ69G9S02",
    2,
    "fixed",
    "2026-12-10T14:24:00.000Z",
    "运行单元测试 bun test transport",
    "第 1/2 轮自动修复已通过",
  ),
  makeStep("01ARZ3NDEKTSV4RRFFQ69G9S03", 3, "running", "2026-12-10T14:28:00.000Z", "实现重连保护"),
];

export const DEMO_STEPS_FAILED: readonly StepProjectionRow[] = [
  makeStep("01ARZ3NDEKTSV4RRFFQ69G9S01", 1, "done", "2026-12-10T14:21:00.000Z", "实现审批中继"),
  makeStep(
    "01ARZ3NDEKTSV4RRFFQ69G9S04",
    2,
    "failed",
    "2026-12-10T14:26:00.000Z",
    "运行单元测试 bun test approval",
    "断言未通过：缺少超时保护",
  ),
];
