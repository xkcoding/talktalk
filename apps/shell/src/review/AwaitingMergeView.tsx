import { Button } from "@heroui/react";
import type { CommandArgs, TaskId } from "@talktalk/protocol";
import { useRef, useState } from "react";

import { Icon } from "../icons/Icon.tsx";
import type { TaskProjectionRow } from "../lanes/board-model.ts";
import { StatusIndicator } from "../status/index.ts";
import { parseSince, type PullRequestSummary } from "./FinalizeMergeViews.tsx";

import "./review.css";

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

const CI_FAILED_NOTE = "PR 上的持续集成检查未通过，请结合日志修复后重新验证。";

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
