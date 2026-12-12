import { newId } from "@talktalk/protocol";

import type {
  FinalizeStepItem,
  PullRequestSummary,
  ReviewEvidenceBundle,
  UnknownEvidenceAttachment,
} from "../index.ts";
import { ATTEMPT_ID, DEMO_NOW_ISO, DEMO_TASKS } from "./fixtures-tasks.ts";

type EvidenceCheck = ReviewEvidenceBundle["evidence"]["checks"][number];

const PASSED_CHECKS: readonly EvidenceCheck[] = [
  {
    id: "chk-1",
    source: "task",
    taskRef: "1.1 审批卡片状态覆盖",
    argv: ["bun", "test", "apps/shell/test/approval/card.test.ts"],
    exitCode: 0,
    durationMs: 420,
    tail: "8 pass, 0 fail",
    result: "pass",
  },
  {
    id: "chk-2",
    source: "default",
    taskRef: "默认检查",
    argv: ["bun", "run", "check:fast"],
    exitCode: 0,
    durationMs: 2800,
    tail: "all gates ok",
    result: "pass",
  },
];

const FAILED_CHECK: EvidenceCheck = {
  id: "chk-3",
  source: "task",
  taskRef: "1.2 审批超时保护",
  argv: ["bun", "test", "apps/shell/test/approval/sending.test.ts"],
  exitCode: 1,
  durationMs: 610,
  tail: "1 fail\nexpected aria-busy to be true",
  result: "fail",
};

function makeBundle(checks: readonly EvidenceCheck[], fixRoundsUsed: number): ReviewEvidenceBundle {
  return {
    evidence: {
      entity: "evidence",
      id: newId("evidence", { next: () => "01ARZ3NDEKTSV4RRFFQ69G9E01" }),
      version: 1,
      asOf: DEMO_NOW_ISO,
      taskId: DEMO_TASKS.review.id,
      attemptId: ATTEMPT_ID,
      generation: 1,
      candidate: {
        candidateSha: "a41c9e2f01928374655647382910a41c9e2f0192",
        headSha: "b52d8f1e11928374655647382910b52d8f1e1192",
        dirtyDigest: "0000000000000000000000000000000000000000000000000000000000000000",
        targetSha: "7d03b18a219283746556473829107d03b18a2192",
      },
      checks: [...checks],
      checklist: [
        { id: "item-manual-1", text: "人工核对浅色与深色基线图集", kind: "manual" },
        { id: "item-review-1", text: "确认无自动合并入口", kind: "needs_owner_review" },
      ],
      flags: [],
      ignoredFilesReused: false,
    },
    deniedCounts: { paths: 1, hosts: 2 },
    fixRounds: { used: fixRoundsUsed, max: 2 },
  };
}

export const DEMO_EVIDENCE = makeBundle(PASSED_CHECKS, 1);
export const DEMO_EVIDENCE_FAILED = makeBundle([...PASSED_CHECKS, FAILED_CHECK], 2);

export const DEMO_FINALIZE_STEPS: readonly FinalizeStepItem[] = [
  { id: "archive", label: "归档变更并提交", state: "step.done" },
  { id: "push", label: "推送分支", state: "step.running", startedAt: DEMO_NOW_ISO },
  { id: "pr", label: "创建拉取请求", state: "pending" },
];

export const DEMO_FINALIZE_CONFLICT_STEPS: readonly FinalizeStepItem[] = [
  { id: "archive", label: "归档变更并提交", state: "step.done" },
  { id: "push", label: "推送分支", state: "step.failed", detail: "目标分支冲突" },
  { id: "pr", label: "创建拉取请求", state: "pending" },
];

export const DEMO_PR: PullRequestSummary = {
  number: 42,
  title: "add-approval-relay",
  url: "https://github.com/xkcoding/talktalk/pull/42",
  ciChecks: [
    { id: "ci-1", name: "check:fast", state: "step.done", detail: "41 秒" },
    { id: "ci-2", name: "shell:playwright", state: "step.done", detail: "1 分 12 秒" },
  ],
};

export const DEMO_PR_FAILED: PullRequestSummary = {
  ...DEMO_PR,
  ciChecks: [{ id: "ci-1", name: "check:fast", state: "step.failed", detail: "1 fail" }],
  failingLogTail: "FAIL apps/shell/test/review/accept.test.ts\nExpected candidateSha to match",
};

export const DEMO_UNKNOWN_EVIDENCE: UnknownEvidenceAttachment = {
  confirmedFacts: ["14:02 派发第 1 次尝试", "14:18 允许执行 gh issue comment 37"],
  unconfirmedItems: ["评论是否已经发出无法确认"],
  diffSummary: "4 个文件 · +88 −12",
  journalTail: ["14:20:31 agent exited", "14:20:32 no result received"],
};

export const DEMO_UNKNOWN_ARCHIVE_EVIDENCE: UnknownEvidenceAttachment = {
  confirmedFacts: ["14:05 你验收了候选提交 a41c9e2", "14:06 归档命令已运行"],
  unconfirmedItems: ["归档后的规格文件缺失一项；没有推送，没有创建拉取请求，没有清理"],
  diffSummary: "6 个文件 · +140 −31",
  journalTail: ["14:06:12 archive exited 0", "14:06:13 probe: file missing"],
};
