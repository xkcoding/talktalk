import { newId, type AttemptId, type EvidenceId, type TaskId } from "@talktalk/protocol";

import type { EvidenceProjectionRow, ReviewEvidenceBundle } from "../../src/review/types.ts";

let evSeq = 1;
function nextIds() {
  const n = evSeq;
  evSeq += 1;
  return { next: () => `01ARZ3NDEKTSV4RRFFQ80E${String(n).padStart(4, "0")}` };
}

export const REVIEW_NOW_ISO = "2026-12-10T14:32:00.000Z";
export const REVIEW_NOW_MS = Date.parse(REVIEW_NOW_ISO);

export const CANDIDATE_SHA_A = "a41c9e2b7d03b18f92c1e4a5d6f708192a3b4c5d";
export const CANDIDATE_SHA_B = "f91e0c4a8b12d34e56f7a8b9c0d1e2f3a4b5c6d7";
export const HEAD_SHA_A = "11223344556677889900aabbccddeeff00112233";
export const TARGET_SHA_A = "7d03b18a9c4e5f60718293a4b5c6d7e8f9012345";

export function makeEvidenceBundle(
  overrides: {
    readonly id?: EvidenceId;
    readonly taskId?: TaskId;
    readonly attemptId?: AttemptId;
    readonly candidateSha?: string;
    readonly checks?: EvidenceProjectionRow["checks"];
    readonly checklist?: EvidenceProjectionRow["checklist"];
    readonly flags?: EvidenceProjectionRow["flags"];
    readonly ignoredFilesReused?: boolean;
    readonly deniedCounts?: { readonly paths: number; readonly hosts: number };
    readonly fixRounds?: { readonly used: number; readonly max: number };
  } = {},
): ReviewEvidenceBundle {
  const evidence: EvidenceProjectionRow = {
    entity: "evidence",
    id: overrides.id ?? newId("evidence", nextIds()),
    version: 1,
    asOf: REVIEW_NOW_ISO,
    taskId: overrides.taskId ?? newId("task", nextIds()),
    attemptId: overrides.attemptId ?? newId("attempt", nextIds()),
    generation: 1,
    candidate: {
      candidateSha: overrides.candidateSha ?? CANDIDATE_SHA_A,
      headSha: HEAD_SHA_A,
      dirtyDigest: "sha256:0011223344556677",
      targetSha: TARGET_SHA_A,
    },
    checks: overrides.checks ?? [
      {
        id: "chk-pass",
        source: "task",
        taskRef: "1.1 渲染审批卡片所有状态",
        argv: ["bun", "test", "apps/shell/test/approval/card.test.ts"],
        exitCode: 0,
        durationMs: 420,
        tail: "11 pass, 0 fail",
        result: "pass",
      },
      {
        id: "chk-fail",
        source: "task",
        taskRef: "1.2 校验第 3 级审批约束",
        argv: ["bun", "test", "apps/shell/test/approval/tier3.test.ts"],
        exitCode: 1,
        durationMs: 1_850,
        tail: "expected allow_for_task absent [REDACTED]",
        result: "fail",
      },
    ],
    checklist: overrides.checklist ?? [
      {
        id: "item-manual-1",
        text: "核对画廊对比图中的浅色与深色效果",
        kind: "manual",
      },
      {
        id: "item-review-1",
        text: "无验证命令任务：确认页面文案符合规范",
        kind: "needs_owner_review",
      },
    ],
    flags: overrides.flags ?? [],
    ignoredFilesReused: overrides.ignoredFilesReused ?? false,
  };

  return {
    evidence,
    deniedCounts: overrides.deniedCounts ?? { paths: 2, hosts: 1 },
    fixRounds: overrides.fixRounds ?? { used: 1, max: 2 },
    unmergedCommitCount: 3,
    diffStats: { files: 9, added: 221, deleted: 44 },
    verifiedAt: "14:31",
    verifyDurationMs: 192_000,
  };
}
