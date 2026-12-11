import { Button } from "@heroui/react";
import type { CommandArgs, TaskId } from "@talktalk/protocol";
import { useRef, useState } from "react";

import { Icon } from "../icons/Icon.tsx";
import type { TaskProjectionRow } from "../lanes/board-model.ts";
import { StatusIndicator, type ReasonOf } from "../status/index.ts";
import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";

import "./review.css";

export async function submitTaskOpenPr(
  client: CommandClient,
  args: CommandArgs<"task.openPr">,
): Promise<CommandOutcome> {
  return await client.issue("task.openPr", args);
}

export type FinalizeStepState = "pending" | "step.running" | "step.done" | "step.failed";

export interface FinalizeStepItem {
  readonly id: string;
  readonly label: string;
  readonly state: FinalizeStepState;
  readonly startedAt?: string;
  readonly detail?: string;
}

export interface CiCheckItem {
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

export interface AwaitingMergeViewProps {
  readonly task: TaskProjectionRow;
  readonly repoLabel: string;
  readonly pr: PullRequestSummary;
  readonly stale?: boolean;
  readonly onOpenPr: (args: CommandArgs<"task.openPr">) => Promise<void> | void;
  readonly onSendBack?: (args: CommandArgs<"task.sendBack">) => Promise<void> | void;
  readonly onRetry?: (args: CommandArgs<"task.retry">) => Promise<void> | void;
  readonly onRequestDiscard?: (taskId: TaskId) => void;
}

const MERGE_CONFLICT_NOTE = "目标分支已有更新，请先解决合并冲突后重新验证。";
const CI_FAILED_NOTE = "PR 上的持续集成检查未通过，请结合日志修复后重新验证。";

function formatAbsoluteTime(iso: string): string {
  const match = /T(\d{2}:\d{2})/.exec(iso);
  return match?.[1] ?? iso;
}

function parseSince(iso: string | undefined): number | undefined {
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

export function AwaitingMergeView({
  task,
  repoLabel,
  pr,
  stale = false,
  onOpenPr,
  onSendBack,
  onRetry,
  onRequestDiscard,
}: AwaitingMergeViewProps) {
  const [busyAction, setBusyAction] = useState<"open" | "sendBack" | "retry" | null>(null);
  const inFlightRef = useRef(false);

  const isCiFailed = task.state === "awaiting_merge" && task.reason === "ci_failed";
  const isDone = task.state === "done";
  const isPrClosed = task.state === "failed" && task.reason === "pr_closed";

  const runAction = async (kind: "open" | "sendBack" | "retry", fn: () => Promise<void> | void) => {
    if (stale || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusyAction(kind);
    try {
      await fn();
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  };

  return (
    <section
      aria-label="拉取请求状态"
      data-slot="awaiting-merge-view"
      data-task-state={task.state}
      data-task-reason={task.reason ?? ""}
      className="bg-surface border-separator flex flex-col gap-3 rounded-[var(--field-radius)] border p-4"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-title text-foreground m-0 truncate">
            #{pr.number} {pr.title}
          </h2>
          <span className="text-caption text-muted">{repoLabel}</span>
        </div>
        {isDone ? (
          <StatusIndicator status="task.done" placement="label" />
        ) : isPrClosed ? (
          <StatusIndicator status="task.failed" reason="task.failed.pr_closed" placement="label" />
        ) : (
          <StatusIndicator
            status="task.awaiting_merge"
            {...(isCiFailed ? { reason: "task.awaiting_merge.ci_failed" } : {})}
            placement="label"
          />
        )}
      </header>

      <div className="text-caption text-muted font-mono truncate" title={pr.url}>
        {pr.url}
      </div>

      {!isDone && !isPrClosed && (
        <p className="text-caption text-muted m-0">
          {isCiFailed
            ? "验收后的持续集成检查未通过，不会自动发起修复。可带检查日志退回修复，完成后将重新验证与验收。"
            : "合入操作请你在代码托管页面确认完成，本应用不执行合入、关闭或批准。"}
        </p>
      )}

      {isDone && <p className="text-caption text-muted m-0">目标拉取请求已合入，工作区已按核心流程收尾完毕。</p>}

      {pr.ciChecks.length > 0 && (
        <ul className="review-rows border-separator m-0 list-none rounded-[var(--radius)] border p-0">
          {pr.ciChecks.map((check) => (
            <li
              key={check.id}
              data-slot="ci-check-row"
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-ui"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-foreground font-mono text-caption">{check.name}</span>
                {check.detail !== undefined && (
                  <span className="text-caption text-muted truncate" title={check.detail}>
                    {check.detail}
                  </span>
                )}
              </div>
              {(() => {
                const since = parseSince(check.startedAt);
                return (
                  <StatusIndicator status={check.state} {...(since !== undefined ? { since } : {})} placement="label" />
                );
              })()}
            </li>
          ))}
        </ul>
      )}

      {isCiFailed && pr.failingLogTail !== undefined && pr.failingLogTail.length > 0 && (
        <pre
          data-slot="ci-log-tail"
          className="bg-background border-separator text-caption text-foreground m-0 overflow-x-auto rounded-[var(--radius)] border p-3 font-mono"
        >
          {pr.failingLogTail}
        </pre>
      )}

      {!isDone && (
        <div className="border-separator flex flex-wrap items-center justify-end gap-2 border-t pt-3">
          {isPrClosed ? (
            <>
              {onRequestDiscard !== undefined && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  {...(stale ? { "aria-disabled": true } : {})}
                  aria-label={stale ? "放弃（核心未连接）" : "放弃"}
                  onPress={() => {
                    if (!stale) onRequestDiscard(task.id);
                  }}
                >
                  放弃
                </Button>
              )}
              {onRetry !== undefined && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  isPending={busyAction === "retry"}
                  data-busy={busyAction === "retry" ? "true" : undefined}
                  {...(stale ? { "aria-disabled": true } : {})}
                  aria-label={stale ? "重试（核心未连接）" : "重试"}
                  onPress={() => {
                    void runAction("retry", () => onRetry({ taskId: task.id }));
                  }}
                >
                  重试
                </Button>
              )}
            </>
          ) : (
            <>
              <Button
                type="button"
                variant={isCiFailed ? "tertiary" : "primary"}
                size="sm"
                isPending={busyAction === "open"}
                data-busy={busyAction === "open" ? "true" : undefined}
                data-testid="open-pr-btn"
                {...(stale ? { "aria-disabled": true } : {})}
                aria-label={stale ? "打开 PR（核心未连接）" : "打开 PR"}
                onPress={() => {
                  void runAction("open", () => onOpenPr({ taskId: task.id }));
                }}
              >
                <Icon name="external-link" size={14} aria-hidden="true" />
                打开 PR
              </Button>
              {isCiFailed && onSendBack !== undefined && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  isPending={busyAction === "sendBack"}
                  data-busy={busyAction === "sendBack" ? "true" : undefined}
                  data-testid="send-back-ci-btn"
                  {...(stale ? { "aria-disabled": true } : {})}
                  aria-label={stale ? "退回修复（核心未连接）" : "退回修复"}
                  onPress={() => {
                    const note =
                      pr.failingLogTail !== undefined && pr.failingLogTail.length > 0
                        ? `${CI_FAILED_NOTE}\n${pr.failingLogTail}`
                        : CI_FAILED_NOTE;
                    void runAction("sendBack", () => onSendBack({ taskId: task.id, note }));
                  }}
                >
                  退回修复
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
