import type { EvidenceRow, Infer } from "@talktalk/protocol";

import { RISKS } from "../status/registry.ts";

export type EvidenceProjectionRow = Infer<typeof EvidenceRow>;
export type EvidenceCheckItem = EvidenceProjectionRow["checks"][number];
export type EvidenceChecklistItem = EvidenceProjectionRow["checklist"][number];
export type EvidenceTamperFlag = EvidenceProjectionRow["flags"][number];

export interface ReviewDeniedCounts {
  readonly paths: number;
  readonly hosts: number;
}

export interface ReviewEvidenceBundle {
  readonly evidence: EvidenceProjectionRow;
  /** Paths and hosts the sandbox denied; absent until the core sends them (the evidence row has none). */
  readonly deniedCounts?: ReviewDeniedCounts;
  readonly fixRounds: { readonly used: number; readonly max: number };
  readonly unmergedCommitCount?: number;
  readonly diffStats?: { readonly files: number; readonly added: number; readonly deleted: number };
  readonly verifiedAt?: string;
  readonly verifyDurationMs?: number;
}

export function shortSha(sha: string): string {
  return sha.length > 7 ? sha.slice(0, 7) : sha;
}

export function tamperFlagConfirmationId(index: number, kind: EvidenceTamperFlag["kind"]): string {
  return `tamper-flag:${index}:${kind}`;
}

export function tamperFlagLabel(kind: EvidenceTamperFlag["kind"]): string {
  switch (kind) {
    case "verification_changed":
      return "验证命令被改动";
    case "tests_removed":
      return "测试被删除或跳过";
    case "checkbox_without_evidence":
      return "任务在缺少证据时被勾选";
    case "outside_worktree":
      return "工作区外存在文件改动";
    case "secret_in_diff":
    default:
      return `改动中检测到疑似${RISKS.credential.label}`;
  }
}

export function checklistKindBadgeLabel(kind: EvidenceChecklistItem["kind"]): string {
  switch (kind) {
    case "manual":
      return "手动检查";
    case "needs_owner_review":
      return "需你检查";
    case "tamper_flag":
      return "完整性提醒";
    case "external_check":
    default:
      return `${RISKS.external.label}核对`;
  }
}

/**
 * Every confirmation id that must be ticked by the owner before `task.accept` becomes active:
 * all checklist items plus one confirmation id per tamper flag.
 */
export function requiredConfirmationIds(
  evidence: Pick<EvidenceProjectionRow, "checklist" | "flags">,
): readonly string[] {
  const ids: string[] = [];
  for (let i = 0; i < evidence.flags.length; i += 1) {
    const flag = evidence.flags[i];
    if (flag !== undefined) ids.push(tamperFlagConfirmationId(i, flag.kind));
  }
  for (const item of evidence.checklist) {
    ids.push(item.id);
  }
  return ids;
}
