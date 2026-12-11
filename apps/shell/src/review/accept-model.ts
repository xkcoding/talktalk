import type { CommandArgs, ProtocolError, StateOf, TaskId } from "@talktalk/protocol";

import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";
import { requiredConfirmationIds, type ReviewEvidenceBundle } from "./types.ts";

export interface AcceptConfirmationState {
  readonly candidateSha: string | null;
  readonly confirmedIds: ReadonlySet<string>;
  readonly notice: string | null;
}

export function initialAcceptState(
  candidateSha: string | null,
  initialConfirmed: readonly string[] = [],
): AcceptConfirmationState {
  return {
    candidateSha,
    confirmedIds: new Set(initialConfirmed),
    notice: null,
  };
}

/**
 * Reconcile owner confirmations against the projection's current candidate SHA and task state
 * (INV-SURFACE-003): any candidate change or re-verification discards all previous checkmarks.
 */
export function reconcileAcceptState(
  prev: AcceptConfirmationState,
  nextCandidateSha: string | null,
  taskState: StateOf<"task">,
): AcceptConfirmationState {
  if (taskState === "verifying") {
    if (prev.confirmedIds.size === 0 && prev.candidateSha === nextCandidateSha) return prev;
    return {
      candidateSha: nextCandidateSha,
      confirmedIds: new Set(),
      notice: "正在重新验证新版本，之前的确认项已清空。",
    };
  }
  if (prev.candidateSha !== nextCandidateSha) {
    return {
      candidateSha: nextCandidateSha,
      confirmedIds: new Set(),
      notice: prev.candidateSha !== null ? "候选版本已更新，请核对新证据后重新确认。" : null,
    };
  }
  return prev;
}

export function toggleAcceptConfirmation(
  prev: AcceptConfirmationState,
  itemId: string,
  confirmed: boolean,
): AcceptConfirmationState {
  const next = new Set(prev.confirmedIds);
  if (confirmed) next.add(itemId);
  else next.delete(itemId);
  return { ...prev, confirmedIds: next };
}

export interface AcceptGatingResult {
  readonly canAccept: boolean;
  readonly remainingCount: number;
  readonly reason: string | null;
}

export function evaluateAcceptGating(input: {
  readonly taskState: StateOf<"task">;
  readonly bundle: ReviewEvidenceBundle | null;
  readonly confirmedIds: ReadonlySet<string>;
  readonly stale: boolean;
  readonly staleReason: string;
}): AcceptGatingResult {
  if (input.stale) {
    return { canAccept: false, remainingCount: 0, reason: input.staleReason };
  }
  if (input.taskState !== "awaiting_review" || input.bundle === null) {
    return { canAccept: false, remainingCount: 0, reason: "当前状态暂不能验收。" };
  }
  const required = requiredConfirmationIds(input.bundle.evidence);
  let remaining = 0;
  for (const id of required) {
    if (!input.confirmedIds.has(id)) remaining += 1;
  }
  if (remaining > 0) {
    return {
      canAccept: false,
      remainingCount: remaining,
      reason: `还有 ${remaining} 项需要你确认`,
    };
  }
  return { canAccept: true, remainingCount: 0, reason: null };
}

/**
 * Build `task.accept` args bound to the displayed `candidateSha` and all confirmed item ids
 * (INV-SURFACE-003). Returns null if any required confirmation is still missing.
 */
export function buildTaskAcceptArgs(
  taskId: TaskId,
  bundle: ReviewEvidenceBundle,
  confirmedIds: ReadonlySet<string>,
): CommandArgs<"task.accept"> | null {
  const required = requiredConfirmationIds(bundle.evidence);
  for (const id of required) {
    if (!confirmedIds.has(id)) return null;
  }
  return {
    taskId,
    candidateSha: bundle.evidence.candidate.candidateSha,
    confirmedItemIds: [...required],
  };
}

export function isStaleCandidateError(error: ProtocolError): boolean {
  return error.code === "precondition_failed" && error.details?.["reason"] === "stale_candidate";
}

/**
 * When `task.accept` returns `precondition_failed` (`stale_candidate`), discard stale checkmarks
 * and surface the factual state transition notice rather than an error apology.
 */
export function applyAcceptOutcome(prev: AcceptConfirmationState, outcome: CommandOutcome): AcceptConfirmationState {
  if (outcome.ok) return prev;
  if (isStaleCandidateError(outcome.error)) {
    return {
      candidateSha: prev.candidateSha,
      confirmedIds: new Set(),
      notice: "候选提交已变化，已更新为最新验证状态。",
    };
  }
  return { ...prev, notice: outcome.display.message };
}

export function submitTaskAccept(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"task.accept">,
): Promise<CommandOutcome> {
  return client.issue("task.accept", args, {
    controlKey: `task.accept:${args.taskId}:${args.candidateSha}`,
  });
}
