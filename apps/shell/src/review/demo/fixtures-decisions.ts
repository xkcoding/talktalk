import { newId, offersFor, tierOf, type RiskId } from "@talktalk/protocol";

import type { ApprovalCardProjection, ApprovalProjectionRow, QuestionCardProjection } from "../../approval/index.ts";
import type { AttentionProjectionRow, TaskProjectionRow } from "../../lanes/index.ts";
import { ATTEMPT_ID, DEMO_NOW_ISO, DEMO_TASKS } from "./fixtures-tasks.ts";

function makeApproval(
  idBody: string,
  task: TaskProjectionRow,
  command: readonly string[],
  risks: readonly RiskId[],
  impactLine: string,
  extra: {
    readonly state?: ApprovalProjectionRow["state"];
    readonly decision?: ApprovalProjectionRow["decision"];
    readonly note?: string;
    readonly resolvedAt?: string;
  } = {},
): ApprovalCardProjection {
  return {
    approval: {
      entity: "approval",
      id: newId("approval", { next: () => idBody }),
      version: 1,
      asOf: DEMO_NOW_ISO,
      state: extra.state ?? "pending",
      since: "2026-12-10T14:29:00.000Z",
      taskId: task.id,
      attemptId: ATTEMPT_ID,
      generation: 1,
      requestKey: `lane_${idBody}/1/req`,
      action: { kind: "exec", summary: command.join(" "), argv: [...command], cwd: "/Users/owner/code/talktalk" },
      risks: [...risks],
      tier: tierOf(risks),
      flags: [],
      offers: [...offersFor(risks)],
      ...(extra.decision !== undefined ? { decision: extra.decision } : {}),
      ...(extra.note !== undefined ? { note: extra.note } : {}),
    },
    attentionId: newId("attention", { next: () => idBody }),
    agentName: "Codex",
    agentMono: "Cx",
    laneLabel: "owner-socket",
    changeId: task.changeId ?? task.title,
    impactLine,
    ...(extra.resolvedAt !== undefined ? { resolvedAt: extra.resolvedAt } : {}),
  };
}

export const DEMO_APPROVAL_PENDING = makeApproval(
  "01ARZ3NDEKTSV4RRFFQ69G9V01",
  DEMO_TASKS.approval,
  ["git", "push", "origin", "change/owner-socket"],
  ["external"],
  "2 个提交将推送到 github.com/xkcoding/talktalk",
);

export const DEMO_APPROVAL_RECEIPTS: readonly ApprovalCardProjection[] = [
  makeApproval(
    "01ARZ3NDEKTSV4RRFFQ69G9V02",
    DEMO_TASKS.running,
    ["rm", "apps/core/src/ws-legacy.ts"],
    ["irreversible"],
    "将永久删除 1 个文件",
    { state: "allowed_once", decision: "allow_once", resolvedAt: "12:58" },
  ),
  makeApproval(
    "01ARZ3NDEKTSV4RRFFQ69G9V03",
    DEMO_TASKS.running,
    ["git", "push", "origin", "change/owner-socket"],
    ["external"],
    "2 个提交将推送到 github.com/xkcoding/talktalk",
    { state: "denied", decision: "deny", note: "先别推送，等验收后再说", resolvedAt: "13:02" },
  ),
];

function makeQuestion(state: QuestionCardProjection["question"]["state"]): QuestionCardProjection {
  return {
    question: {
      entity: "question",
      id: newId("question", { next: () => "01ARZ3NDEKTSV4RRFFQ69G9Q01" }),
      version: 1,
      asOf: DEMO_NOW_ISO,
      state,
      since: "2026-12-10T14:10:00.000Z",
      taskId: DEMO_TASKS.question.id,
      attemptId: ATTEMPT_ID,
      generation: 1,
      source: "tt_ask",
      text: "是否沿用现有帧头字段？",
      options: [
        { id: "keep", label: "沿用现有字段" },
        { id: "new", label: "改用新的长度前缀" },
      ],
      ...(state === "answered" ? { answer: { optionId: "keep" } } : {}),
    },
    attentionId: newId("attention", { next: () => "01ARZ3NDEKTSV4RRFFQ69G9N03" }),
    agentName: "Codex",
    agentMono: "Cx",
    laneLabel: "owner-socket",
    changeId: "owner-socket",
    ...(state === "answered" ? { answeredAt: "14:32" } : {}),
  };
}

export const DEMO_QUESTION_PENDING = makeQuestion("pending");
export const DEMO_QUESTION_ANSWERED = makeQuestion("answered");

function makeAttention(
  idBody: string,
  kind: AttentionProjectionRow["kind"],
  task: TaskProjectionRow,
  question: string,
): AttentionProjectionRow {
  return {
    entity: "attention",
    id: newId("attention", { next: () => idBody }),
    version: 1,
    asOf: DEMO_NOW_ISO,
    kind,
    origin: { taskId: task.id, attemptId: ATTEMPT_ID, generation: 1 },
    subject: { entity: "task", id: task.id },
    question,
    options: [],
    dedupeKey: `${kind}:${idBody}`,
    state: "open",
    since: DEMO_NOW_ISO,
  };
}

const ROW_ITEMS: readonly AttentionProjectionRow[] = [
  makeAttention("01ARZ3NDEKTSV4RRFFQ69G9N01", "review", DEMO_TASKS.review, "add-approval-relay 已通过验证，等你验收"),
  makeAttention(
    "01ARZ3NDEKTSV4RRFFQ69G9N02",
    "merge",
    DEMO_TASKS.awaitingMerge,
    "PR #42 检查通过，等你在 GitHub 上合并",
  ),
  makeAttention(
    "01ARZ3NDEKTSV4RRFFQ69G9N04",
    "unknown_outcome",
    DEMO_TASKS.unknownLost,
    "keychain-ffi 的 gh issue comment 37 可能已执行，需要你确认",
  ),
];

const APPROVAL_ITEM: AttentionProjectionRow = {
  ...makeAttention(
    "01ARZ3NDEKTSV4RRFFQ69G9V01",
    "approval",
    DEMO_TASKS.approval,
    "git push origin change/owner-socket",
  ),
  id: DEMO_APPROVAL_PENDING.attentionId,
};

const QUESTION_ITEM: AttentionProjectionRow = {
  ...makeAttention("01ARZ3NDEKTSV4RRFFQ69G9N03", "question", DEMO_TASKS.question, "是否沿用现有帧头字段？"),
  id: DEMO_QUESTION_PENDING.attentionId,
};

export const DEMO_NEEDS_YOU_ITEMS: readonly AttentionProjectionRow[] = [APPROVAL_ITEM, QUESTION_ITEM, ...ROW_ITEMS];
