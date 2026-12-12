import { AlertDialog, Button } from "@heroui/react";
import type { Infer, StepRow, TaskId } from "@talktalk/protocol";
import { useMemo, useState, type ReactNode } from "react";

import { StaleActionButton } from "../app/StaleActionButton.tsx";
import type { VisibleSubjectsRegistry } from "../app/visible-subjects.ts";
import { ApprovalCard, ApprovalQueue, type ApprovalCardProjection, type ApprovalCommand } from "../approval/index.ts";
import { formatClockHm, parseTimestampMs } from "../approval/types.ts";
import { Icon } from "../icons/Icon.tsx";
import { labelOf, LONG_TASK_MS, StatusIndicator } from "../status/index.ts";
import { taskReasonCode, taskStatusKey, type TaskProjectionRow } from "./board-model.ts";
import { useRegisterVisibleSubjects, type VisibleSubjectEntry } from "./routing.ts";

import "./lanes.css";

export type StepProjectionRow = Infer<typeof StepRow>;

const EMPTY_APPROVALS: readonly ApprovalCardProjection[] = [];
const EMPTY_MANDATE: readonly (readonly [string, string])[] = [];

export interface LaneDetailProps {
  readonly task: TaskProjectionRow;
  readonly repoLabel: string;
  readonly agentName: string;
  readonly steps: readonly StepProjectionRow[];
  readonly approvals?: readonly ApprovalCardProjection[];
  readonly mandateSummary?: readonly (readonly [string, string])[];
  readonly openDecisionSlot?: ReactNode;
  readonly stale?: boolean;
  readonly cancelBusy?: boolean;
  readonly nowMs?: number;
  readonly onBack?: () => void;
  readonly onOpenLane?: (taskId: TaskId) => void;
  readonly onCancelTask?: (taskId: TaskId) => void;
  readonly onApprovalCommand?: (command: ApprovalCommand) => unknown;
  readonly visibleSubjects?: VisibleSubjectsRegistry;
}

function renderTitleTaskStatus(task: TaskProjectionRow) {
  const sinceMs = parseTimestampMs(task.since);
  const sinceProps = sinceMs !== undefined ? { since: sinceMs } : {};
  if (task.state === "blocked") {
    const r = taskReasonCode("blocked", task.reason);
    return (
      <StatusIndicator
        status="task.blocked"
        placement="label"
        {...sinceProps}
        {...(r !== undefined ? { reason: r } : {})}
      />
    );
  }
  if (task.state === "awaiting_merge") {
    const r = taskReasonCode("awaiting_merge", task.reason);
    return (
      <StatusIndicator
        status="task.awaiting_merge"
        placement="label"
        {...sinceProps}
        {...(r !== undefined ? { reason: r } : {})}
      />
    );
  }
  if (task.state === "failed") {
    const r = taskReasonCode("failed", task.reason);
    return (
      <StatusIndicator
        status="task.failed"
        placement="label"
        {...sinceProps}
        {...(r !== undefined ? { reason: r } : {})}
      />
    );
  }
  if (task.state === "outcome_unknown") {
    const r = taskReasonCode("outcome_unknown", task.reason);
    return (
      <StatusIndicator
        status="task.outcome_unknown"
        placement="label"
        {...sinceProps}
        {...(r !== undefined ? { reason: r } : {})}
      />
    );
  }
  return <StatusIndicator status={taskStatusKey(task.state)} placement="label" {...sinceProps} />;
}

function StepTimelineRow({
  step,
  nowMs,
  stale,
  cancelBusy,
  onStop,
}: {
  readonly step: StepProjectionRow;
  readonly nowMs?: number;
  readonly stale: boolean;
  readonly cancelBusy: boolean;
  readonly onStop?: () => void;
}) {
  const sinceMs = parseTimestampMs(step.since);
  const isLongWait =
    step.state === "running" && sinceMs !== undefined && nowMs !== undefined && nowMs - sinceMs >= LONG_TASK_MS;

  return (
    <li
      className="grid grid-cols-[52px_1fr_auto] items-center gap-3 px-4 py-2.5"
      data-testid="lane-step-row"
      data-step-id={step.id}
      data-step-state={step.state}
    >
      <time className="text-caption text-muted tabular-nums">{formatClockHm(step.since)}</time>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-ui min-w-0 break-words">{step.title}</span>
        {step.detail !== undefined && step.detail.length > 0 && (
          <span className="text-caption text-muted min-w-0 break-words">{step.detail}</span>
        )}
      </div>
      <div className="flex flex-none items-center gap-2">
        {step.state === "fixed" ? (
          <span className="flex items-center gap-1.5" data-testid="step-fixed-transition">
            <StatusIndicator status="step.failed" placement="label" />
            <span className="text-muted" aria-hidden="true">
              →
            </span>
            <StatusIndicator status="step.fixed" placement="label" />
          </span>
        ) : step.state === "done" ? (
          <StatusIndicator status="step.done" placement="icon" />
        ) : (
          <StatusIndicator
            status={`step.${step.state}`}
            placement="label"
            {...(sinceMs !== undefined ? { since: sinceMs } : {})}
          />
        )}
        {isLongWait && onStop !== undefined && (
          <Button
            size="sm"
            variant="ghost"
            className="min-h-[28px]"
            isPending={cancelBusy}
            isDisabled={stale}
            data-testid="step-long-wait-stop"
            onPress={onStop}
          >
            停止
          </Button>
        )}
      </div>
    </li>
  );
}

export function LaneDetail({
  task,
  repoLabel,
  agentName,
  steps,
  approvals = EMPTY_APPROVALS,
  mandateSummary = EMPTY_MANDATE,
  openDecisionSlot,
  stale = false,
  cancelBusy = false,
  nowMs,
  onBack,
  onOpenLane,
  onCancelTask,
  onApprovalCommand,
  visibleSubjects,
}: LaneDetailProps) {
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);

  const detailSubjects = useMemo<readonly VisibleSubjectEntry[]>(
    () => [
      { entity: "task", id: task.id },
      ...approvals.map((a) => ({ entity: "approval" as const, id: a.approval.id })),
    ],
    [task.id, approvals],
  );
  useRegisterVisibleSubjects(visibleSubjects, detailSubjects);

  const orderedSteps = [...steps].toSorted((a, b) => a.ordinal - b.ordinal);
  const openApprovals = approvals.filter(
    (a) => a.approval.state === "pending" || a.approval.state === "sending" || a.approval.state === "delivery_failed",
  );
  const settledApprovals = approvals.filter(
    (a) => a.approval.state !== "pending" && a.approval.state !== "sending" && a.approval.state !== "delivery_failed",
  );
  const canCancel =
    task.state === "queued" ||
    task.state === "running" ||
    task.state === "waiting_approval" ||
    task.state === "blocked" ||
    task.state === "verifying";
  const staleReason = `${labelOf("core.disconnected")}，暂时无法操作`;
  const changeLabel = task.changeId ?? task.title;

  const requestCancel = () => {
    if (stale || cancelBusy || !canCancel) return;
    setConfirmCancelOpen(true);
  };

  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6 px-6 py-6" data-testid="lane-detail">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          {onBack !== undefined && (
            <Button size="sm" variant="ghost" onPress={onBack} data-testid="lane-detail-back">
              <Icon name="arrow-left" size={14} />
              任务
            </Button>
          )}
          <h2 className="text-title m-0 min-w-0 truncate">{changeLabel}</h2>
        </div>

        <div className="flex flex-none items-center gap-2">
          {renderTitleTaskStatus(task)}
          {onOpenLane !== undefined &&
            (stale ? (
              <StaleActionButton
                label="打开终端"
                stale
                staleReason={staleReason}
                testId="lane-open-terminal"
                onPress={() => undefined}
              />
            ) : (
              <Button
                size="sm"
                variant="tertiary"
                className="min-h-[28px]"
                data-testid="lane-open-terminal"
                onPress={() => onOpenLane(task.id)}
              >
                <Icon name="terminal" size={14} />
                打开终端
              </Button>
            ))}
          {canCancel &&
            onCancelTask !== undefined &&
            (stale ? (
              <StaleActionButton
                label="取消任务"
                stale
                staleReason={staleReason}
                testId="lane-cancel-task"
                onPress={() => undefined}
              />
            ) : (
              <Button
                size="sm"
                variant="ghost"
                className="min-h-[28px]"
                isPending={cancelBusy}
                data-busy={cancelBusy ? "true" : undefined}
                data-testid="lane-cancel-task"
                onPress={requestCancel}
              >
                取消任务
              </Button>
            ))}
        </div>
      </header>

      <p className="text-caption text-muted m-0 flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
        <span>{repoLabel}</span>
        <span>{agentName}</span>
        {task.branch !== undefined && (
          <span className="inline-flex items-center gap-1">
            <Icon name="git-branch" size={14} />
            <span className="font-mono">{task.branch}</span>
          </span>
        )}
        <span data-testid="lane-fix-rounds" className="tabular-nums">
          自动修复 {task.fixRounds.used}/{task.fixRounds.max} 轮
        </span>
      </p>

      <section className="flex flex-col gap-2" aria-label="待你决定" data-testid="lane-open-decisions">
        <h3 className="text-caption text-muted m-0 px-1 font-medium">待你决定</h3>
        {openDecisionSlot ??
          (openApprovals.length > 0 && onApprovalCommand !== undefined ? (
            <ApprovalQueue items={openApprovals} onCommand={onApprovalCommand} stale={stale} />
          ) : (
            <p className="text-ui text-muted m-0 px-1">没有待你决定的事。</p>
          ))}
      </section>

      <section className="flex flex-col gap-2" aria-label="过程" data-testid="lane-timeline">
        <h3 className="text-caption text-muted m-0 px-1 font-medium">过程</h3>
        <div className="bg-surface shadow-surface overflow-hidden rounded-xl">
          <ol className="lanes-rows m-0 list-none p-0">
            {orderedSteps.map((step) => (
              <StepTimelineRow
                key={step.id}
                step={step}
                stale={stale}
                cancelBusy={cancelBusy}
                {...(nowMs !== undefined ? { nowMs } : {})}
                {...(canCancel && onCancelTask !== undefined ? { onStop: requestCancel } : {})}
              />
            ))}
            {settledApprovals.map((item) => (
              <li key={item.approval.id} className="px-4 py-2.5" data-testid="lane-settled-approval">
                <ApprovalCard
                  projection={item}
                  onCommand={onApprovalCommand ?? (() => undefined)}
                  stale={stale}
                  active={false}
                />
              </li>
            ))}
          </ol>
        </div>
      </section>

      {mandateSummary.length > 0 && (
        <section className="flex flex-col gap-2" aria-label="权限范围" data-testid="lane-mandate-summary">
          <h3 className="text-caption text-muted m-0 px-1 font-medium">权限范围</h3>
          <dl className="bg-surface shadow-surface m-0 grid grid-cols-[120px_1fr] gap-x-4 gap-y-2 rounded-xl px-4 py-3 text-ui">
            {mandateSummary.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-caption text-muted">{k}</dt>
                <dd className="m-0 font-mono text-caption">{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      <AlertDialog.Backdrop isOpen={confirmCancelOpen} onOpenChange={setConfirmCancelOpen}>
        <AlertDialog.Container>
          <AlertDialog.Dialog className="sm:max-w-[420px]">
            <AlertDialog.Header>
              <AlertDialog.Heading>取消 {changeLabel}？</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              <p className="text-ui m-0">{agentName} 会被停止，待发送的回答不再发出。工作区保留，可以之后放弃。</p>
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button slot="close" variant="tertiary">
                取消
              </Button>
              <Button
                slot="close"
                variant="danger"
                data-testid="lane-confirm-cancel"
                onPress={() => onCancelTask?.(task.id)}
              >
                取消任务
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </div>
  );
}
