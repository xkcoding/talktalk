import type { Infer, RiskId, StateOf, TaskRow } from "@talktalk/protocol";

import { KINDS, specOf, type ReasonCode, type ReasonOf, type StatusKey } from "../status/registry.ts";

export type TaskProjectionRow = Infer<typeof TaskRow>;
export type TaskStateKey = StateOf<"task">;
export type TaskStatusKey = Extract<StatusKey, `task.${string}`>;

export const ALL_TASK_STATES: readonly TaskStateKey[] = [
  "queued",
  "running",
  "waiting_approval",
  "blocked",
  "verifying",
  "awaiting_review",
  "finalizing",
  "awaiting_merge",
  "done",
  "failed",
  "cancelled",
  "outcome_unknown",
] as const;

export const LANES_EMPTY_POEM = "行到水穷处，坐看云起时。";
export const LANES_EMPTY_SOURCE = "王维《终南别业》";

export interface TaskBoardItem {
  readonly task: TaskProjectionRow;
  readonly repoLabel: string;
  readonly agentName: string;
  readonly note?: string;
  readonly pendingApproval?: {
    readonly command: string;
    readonly risk: RiskId;
  };
  readonly questionText?: string;
  readonly endedAt?: string;
}

export function taskStatusKey(state: TaskStateKey): TaskStatusKey {
  return `task.${state}`;
}

export function taskReasonCode(state: "blocked", reason: string | undefined): ReasonOf<"task.blocked"> | undefined;
export function taskReasonCode(
  state: "awaiting_merge",
  reason: string | undefined,
): ReasonOf<"task.awaiting_merge"> | undefined;
export function taskReasonCode(state: "failed", reason: string | undefined): ReasonOf<"task.failed"> | undefined;
export function taskReasonCode(
  state: "outcome_unknown",
  reason: string | undefined,
): ReasonOf<"task.outcome_unknown"> | undefined;
export function taskReasonCode(state: TaskStateKey, reason: string | undefined): ReasonCode | undefined;
export function taskReasonCode(state: TaskStateKey, reason: string | undefined): ReasonCode | undefined {
  if (reason === undefined) return undefined;
  if (state === "blocked") {
    if (reason === "dependency") return "task.blocked.dependency";
    if (reason === "owner_input") return "task.blocked.owner_input";
    if (reason === "merge_conflict") return "task.blocked.merge_conflict";
    if (reason === "remote_diverged") return "task.blocked.remote_diverged";
  }
  if (state === "awaiting_merge" && reason === "ci_failed") return "task.awaiting_merge.ci_failed";
  if (state === "failed") {
    if (reason === "tests") return "task.failed.tests";
    if (reason === "agent_exit") return "task.failed.agent_exit";
    if (reason === "agent_start") return "task.failed.agent_start";
    if (reason === "pr_closed") return "task.failed.pr_closed";
    if (reason === "timeout") return "task.failed.timeout";
  }
  if (state === "outcome_unknown") {
    if (reason === "lost_contact") return "task.outcome_unknown.lost_contact";
    if (reason === "lane_host_lost") return "task.outcome_unknown.lane_host_lost";
    if (reason === "verify_unclear") return "task.outcome_unknown.verify_unclear";
    if (reason === "archive_unconfirmed") return "task.outcome_unknown.archive_unconfirmed";
    if (reason === "setup_unconfirmed") return "task.outcome_unknown.setup_unconfirmed";
  }
  return undefined;
}

export function isTerminalTaskState(state: TaskStateKey): boolean {
  return state === "done" || state === "failed" || state === "cancelled";
}

export function isNeedsOwnerTask(task: Pick<TaskProjectionRow, "state" | "reason">): boolean {
  if (
    task.state === "waiting_approval" ||
    task.state === "awaiting_review" ||
    task.state === "awaiting_merge" ||
    task.state === "outcome_unknown"
  ) {
    return true;
  }
  return task.state === "blocked" && task.reason === "owner_input";
}

/** Order within needs-you: approvals -> questions -> review -> merge -> unknown. */
export function needsOwnerRank(task: Pick<TaskProjectionRow, "state" | "reason">): number {
  if (task.state === "waiting_approval") return 0;
  if (task.state === "blocked" && task.reason === "owner_input") return 1;
  if (task.state === "awaiting_review") return 2;
  if (task.state === "awaiting_merge") return 3;
  if (task.state === "outcome_unknown") return 4;
  return 99;
}

function registryPriorityOfTask(task: Pick<TaskProjectionRow, "state">): number {
  return KINDS[specOf(taskStatusKey(task.state)).kind].priority;
}

function sinceMsOf(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Order tasks by registry priority (needs_owner -> unknown -> error -> warning -> active ->
 * queued -> success -> ended), breaking needs-you ties by needsOwnerRank, then longest wait.
 */
export function orderBoardTasks(items: readonly TaskBoardItem[]): TaskBoardItem[] {
  return [...items].toSorted((a, b) => {
    const aNeeds = isNeedsOwnerTask(a.task);
    const bNeeds = isNeedsOwnerTask(b.task);
    if (aNeeds && bNeeds) {
      const rankDiff = needsOwnerRank(a.task) - needsOwnerRank(b.task);
      if (rankDiff !== 0) return rankDiff;
      return sinceMsOf(a.task.since) - sinceMsOf(b.task.since);
    }
    if (aNeeds !== bNeeds) return aNeeds ? -1 : 1;

    const aTerminal = isTerminalTaskState(a.task.state);
    const bTerminal = isTerminalTaskState(b.task.state);
    if (aTerminal !== bTerminal) return aTerminal ? 1 : -1;

    const prioDiff = registryPriorityOfTask(a.task) - registryPriorityOfTask(b.task);
    if (prioDiff !== 0) return prioDiff;

    return sinceMsOf(a.task.since) - sinceMsOf(b.task.since);
  });
}

export interface GroupedBoardTasks {
  readonly needs: readonly TaskBoardItem[];
  readonly active: readonly TaskBoardItem[];
  readonly queued: readonly TaskBoardItem[];
  readonly ended: readonly TaskBoardItem[];
}

export function groupBoardTasks(items: readonly TaskBoardItem[]): GroupedBoardTasks {
  const ordered = orderBoardTasks(items);
  const needs: TaskBoardItem[] = [];
  const active: TaskBoardItem[] = [];
  const queued: TaskBoardItem[] = [];
  const ended: TaskBoardItem[] = [];
  for (const item of ordered) {
    if (isTerminalTaskState(item.task.state)) {
      ended.push(item);
    } else if (isNeedsOwnerTask(item.task)) {
      needs.push(item);
    } else if (item.task.state === "queued") {
      queued.push(item);
    } else {
      active.push(item);
    }
  }
  return { needs, active, queued, ended };
}

/** Split an identifier or path for middle truncation while preserving the trailing segment. */
export function middleTruncateParts(text: string): { readonly head: string; readonly tail: string } {
  const slashIdx = text.lastIndexOf("/");
  if (slashIdx > 0 && slashIdx < text.length - 1) {
    return { head: text.slice(0, slashIdx + 1), tail: text.slice(slashIdx + 1) };
  }
  if (text.length <= 16) {
    return { head: text, tail: "" };
  }
  const keepTail = Math.min(10, Math.floor(text.length / 2));
  return {
    head: text.slice(0, text.length - keepTail),
    tail: text.slice(text.length - keepTail),
  };
}

export function boardRowActionLabel(task: Pick<TaskProjectionRow, "state" | "reason">): string | null {
  switch (task.state) {
    case "waiting_approval":
      return "审批";
    case "blocked":
      return task.reason === "owner_input" ? "回答" : task.reason === "merge_conflict" ? "查看" : null;
    case "awaiting_review":
      return "验收";
    case "awaiting_merge":
    case "outcome_unknown":
    case "running":
    case "verifying":
    case "finalizing":
      return "查看";
    case "failed":
      return "重试";
    case "queued":
    case "done":
    case "cancelled":
    default:
      return null;
  }
}
