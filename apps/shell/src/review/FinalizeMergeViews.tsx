import { Button } from "@heroui/react";
import type { CommandArgs } from "@talktalk/protocol";

import type { TaskProjectionRow } from "../lanes/board-model.ts";
import { StatusIndicator, type ReasonOf } from "../status/index.ts";
import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";

import "./review.css";

export async function submitTaskOpenPr(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"task.openPr">,
): Promise<CommandOutcome> {
  return await client.issue("task.openPr", args);
}

type FinalizeStepState = "pending" | "step.running" | "step.done" | "step.failed";

export interface FinalizeStepItem {
  readonly id: string;
  readonly label: string;
  readonly state: FinalizeStepState;
  readonly startedAt?: string;
  readonly detail?: string;
}

interface CiCheckItem {
  readonly id: string;
  readonly name: string;
  readonly state: "step.running" | "step.done" | "step.failed";
  readonly startedAt?: string;
  readonly detail?: string;
}

export interface PullRequestSummary {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly ciChecks: readonly CiCheckItem[];
  readonly failingLogTail?: string;
}

export interface FinalizeViewProps {
  readonly task: TaskProjectionRow;
  readonly repoLabel: string;
  readonly acceptedAt?: string;
  readonly steps: readonly FinalizeStepItem[];
  readonly stale?: boolean;
  readonly onOpenLane?: (args: CommandArgs<"task.openLane">) => Promise<void> | void;
  readonly onSendBack?: (args: CommandArgs<"task.sendBack">) => Promise<void> | void;
}

const MERGE_CONFLICT_NOTE = "目标分支已有更新，请先解决合并冲突后重新验证。";

function formatAbsoluteTime(iso: string): string {
  const match = /T(\d{2}:\d{2})/.exec(iso);
  return match?.[1] ?? iso;
}

export function parseSince(iso: string | undefined): number | undefined {
  if (iso === undefined) return undefined;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function isBlockedReason(reason: string | undefined): reason is ReasonOf<"task.blocked"> {
  return (
    reason === "task.blocked.dependency" ||
    reason === "task.blocked.owner_input" ||
    reason === "task.blocked.merge_conflict" ||
    reason === "task.blocked.remote_diverged"
  );
}

function blockedReasonFromTask(task: TaskProjectionRow): ReasonOf<"task.blocked"> | undefined {
  if (task.reason === undefined) return undefined;
  const full = `task.blocked.${task.reason}`;
  return isBlockedReason(full) ? full : undefined;
}

export function FinalizeView({
  task,
  repoLabel,
  acceptedAt,
  steps,
  stale = false,
  onOpenLane,
  onSendBack,
}: FinalizeViewProps) {
  const isConflict = task.state === "blocked" && task.reason === "merge_conflict";
  const blockedReason = isConflict ? blockedReasonFromTask(task) : undefined;
  const acceptedClock = acceptedAt !== undefined ? formatAbsoluteTime(acceptedAt) : null;
  const finalizingSince = parseSince(task.asOf);

  return (
    <section
      aria-label="收尾进度"
      data-slot="finalize-view"
      data-task-state={task.state}
      className="bg-surface border-separator flex flex-col gap-3 rounded-[var(--field-radius)] border p-4"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-title text-foreground m-0">{task.changeId ?? task.id}</h2>
          <span className="text-caption text-muted">{repoLabel}</span>
        </div>
        {isConflict ? (
          <StatusIndicator
            status="task.blocked"
            {...(blockedReason !== undefined ? { reason: blockedReason } : {})}
            placement="label"
          />
        ) : (
          <StatusIndicator
            status="task.finalizing"
            {...(finalizingSince !== undefined ? { since: finalizingSince } : {})}
            placement="label"
          />
        )}
      </header>

      <p className="text-caption text-muted m-0">
        {acceptedClock !== null
          ? `已于 ${acceptedClock} 验收。收尾期间不能退回；目标分支有冲突时会回到这里。`
          : "收尾期间不能退回；目标分支有冲突时会回到这里。"}
      </p>

      <ol className="review-rows border-separator m-0 list-none rounded-[var(--radius)] border p-0">
        {steps.map((step, idx) => (
          <li
            key={step.id}
            data-slot="finalize-step"
            data-step-state={step.state}
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-ui"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-caption text-muted font-mono tabular-nums">{idx + 1}.</span>
              <span className="text-foreground font-medium">{step.label}</span>
              {step.detail !== undefined && (
                <span className="text-caption text-muted truncate" title={step.detail}>
                  {step.detail}
                </span>
              )}
            </div>
            {step.state === "pending" ? (
              <span className="text-caption text-muted">未开始</span>
            ) : (
              (() => {
                const since = parseSince(step.startedAt);
                return (
                  <StatusIndicator status={step.state} {...(since !== undefined ? { since } : {})} placement="label" />
                );
              })()
            )}
          </li>
        ))}
      </ol>

      {isConflict && (
        <div
          data-slot="merge-conflict-actions"
          className="border-separator flex flex-wrap items-center justify-between gap-2 border-t pt-3"
        >
          <span className="text-caption text-muted">可在工作区中处理冲突，或退回给编码代理继续修正。</span>
          <div className="flex items-center gap-2">
            {onOpenLane !== undefined && (
              <Button
                type="button"
                variant="tertiary"
                size="sm"
                {...(stale ? { "aria-disabled": true } : {})}
                aria-label={stale ? "打开工作区（核心未连接）" : "打开工作区"}
                onPress={() => {
                  if (!stale) void onOpenLane({ taskId: task.id });
                }}
              >
                打开工作区
              </Button>
            )}
            {onSendBack !== undefined && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                {...(stale ? { "aria-disabled": true } : {})}
                aria-label={stale ? "退回修改（核心未连接）" : "退回修改"}
                onPress={() => {
                  if (!stale) void onSendBack({ taskId: task.id, note: MERGE_CONFLICT_NOTE });
                }}
              >
                退回修改
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
