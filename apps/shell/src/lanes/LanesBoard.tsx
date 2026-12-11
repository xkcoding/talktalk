import { Button, Skeleton, Tooltip } from "@heroui/react";
import type { TaskId } from "@talktalk/protocol";
import { useMemo, type ReactNode } from "react";

import { EmptyPoem } from "../app/EmptyPoem.tsx";
import { StaleActionButton } from "../app/StaleActionButton.tsx";
import type { VisibleSubjectsRegistry } from "../app/visible-subjects.ts";
import { formatClockHm, parseTimestampMs } from "../approval/types.ts";
import { Icon } from "../icons/Icon.tsx";
import { aggregate, counter, labelOf, StatusCapsule, StatusIndicator } from "../status/index.ts";
import { reasonOf } from "../status/registry.ts";
import { RiskChip } from "../status/RiskChip.tsx";
import {
  boardRowActionLabel,
  groupBoardTasks,
  LANES_EMPTY_POEM,
  LANES_EMPTY_SOURCE,
  middleTruncateParts,
  taskReasonCode,
  taskStatusKey,
  type TaskBoardItem,
  type TaskStatusKey,
} from "./board-model.ts";
import { useRegisterVisibleSubjects } from "./routing.ts";

import "./lanes.css";

export interface LanesBoardProps {
  readonly items: readonly TaskBoardItem[];
  readonly stale?: boolean;
  readonly loading?: boolean;
  readonly error?: { readonly message: string; readonly nextStep: string } | null;
  readonly onOpenTask?: (taskId: TaskId) => void;
  readonly onRetryTask?: (taskId: TaskId) => void;
  readonly onDispatch?: () => void;
  readonly onRetryLoad?: () => void;
  readonly visibleSubjects?: VisibleSubjectsRegistry;
}

export function MiddleTruncatedText({ value, className }: { readonly value: string; readonly className?: string }) {
  const { head, tail } = middleTruncateParts(value);
  return (
    <Tooltip delay={200}>
      <Tooltip.Trigger>
        <span className={`lanes-mid-trunc ${className ?? ""}`} title={value} aria-label={value} data-full-value={value}>
          <span className="lanes-mid-trunc__head">{head}</span>
          {tail.length > 0 && <span className="lanes-mid-trunc__tail">{tail}</span>}
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content>{value}</Tooltip.Content>
    </Tooltip>
  );
}

function renderTaskStatusRow(item: TaskBoardItem) {
  const { task } = item;
  const sinceMs = parseTimestampMs(task.since);
  const sinceProps = sinceMs !== undefined ? { since: sinceMs } : {};
  if (task.state === "blocked") {
    const r = taskReasonCode("blocked", task.reason);
    return (
      <StatusIndicator
        status="task.blocked"
        placement="row"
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
        placement="row"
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
        placement="row"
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
        placement="row"
        {...sinceProps}
        {...(r !== undefined ? { reason: r } : {})}
      />
    );
  }
  return <StatusIndicator status={taskStatusKey(task.state)} placement="row" {...sinceProps} />;
}

function BoardSection({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title} data-testid={`lanes-group-${title}`}>
      <h2 className="text-caption text-muted m-0 px-1 font-medium">{title}</h2>
      <div className="bg-surface shadow-surface overflow-hidden rounded-xl">{children}</div>
    </section>
  );
}

function TaskBoardRow({
  item,
  stale,
  onOpenTask,
  onRetryTask,
}: {
  readonly item: TaskBoardItem;
  readonly stale: boolean;
  readonly onOpenTask?: (taskId: TaskId) => void;
  readonly onRetryTask?: (taskId: TaskId) => void;
}) {
  const { task, repoLabel, agentName } = item;
  const statusKey = taskStatusKey(task.state);
  const changeLabel = task.changeId ?? task.title;
  const reasonCode = taskReasonCode(task.state, task.reason);
  const reasonText = reasonCode !== undefined ? reasonOf(reasonCode) : "";
  const rowAria = [changeLabel, labelOf(statusKey), reasonText, agentName].filter(Boolean).join("，");
  const actionLabel = boardRowActionLabel(task);
  const clockText = formatClockHm(item.endedAt ?? task.since);

  const handleAction = () => {
    if (task.state === "failed") {
      onRetryTask?.(task.id);
    } else {
      onOpenTask?.(task.id);
    }
  };

  return (
    <li
      className="flex items-center gap-3 px-4 py-3"
      data-testid="lanes-row"
      data-task-id={task.id}
      data-status-key={statusKey}
      aria-label={rowAria}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <MiddleTruncatedText value={changeLabel} className="text-ui font-medium" />
          <span className="text-caption text-muted flex-none">
            {repoLabel} · {agentName}
          </span>
        </div>
        <div className="text-caption text-muted flex min-w-0 items-center gap-2">
          {renderTaskStatusRow(item)}
          {item.note !== undefined && item.note.length > 0 && <span className="min-w-0 truncate">· {item.note}</span>}
        </div>
        {item.pendingApproval !== undefined && (
          <div className="flex min-w-0 items-center gap-2">
            <code
              className="bg-surface-secondary text-code min-w-0 truncate rounded-md px-1.5 py-0.5 font-mono"
              title={item.pendingApproval.command}
            >
              {item.pendingApproval.command}
            </code>
            <RiskChip risk={item.pendingApproval.risk} />
          </div>
        )}
        {item.questionText !== undefined && item.questionText.length > 0 && (
          <p className="text-ui m-0 min-w-0 truncate">{item.questionText}</p>
        )}
      </div>

      <time
        className="text-caption text-muted w-[44px] flex-none text-right whitespace-nowrap tabular-nums"
        data-testid="lanes-row-time"
      >
        {clockText}
      </time>

      <div className="flex w-[72px] flex-none justify-end">
        {actionLabel !== null &&
          (stale ? (
            <StaleActionButton
              label={actionLabel}
              stale
              staleReason={`${labelOf("core.disconnected")}，暂时无法操作`}
              testId={`lanes-action-${task.id}`}
              onPress={() => undefined}
            />
          ) : (
            <Button
              size="sm"
              variant="tertiary"
              className="min-h-[28px]"
              data-testid={`lanes-action-${task.id}`}
              onPress={handleAction}
            >
              {actionLabel}
            </Button>
          ))}
      </div>
    </li>
  );
}

export function LanesBoard({
  items,
  stale = false,
  loading = false,
  error = null,
  onOpenTask,
  onRetryTask,
  onDispatch,
  onRetryLoad,
  visibleSubjects,
}: LanesBoardProps) {
  const boardSubjects = useMemo(() => items.map((it) => ({ entity: "task" as const, id: it.task.id })), [items]);
  useRegisterVisibleSubjects(visibleSubjects, boardSubjects);
  const groups = groupBoardTasks(items);
  const liveItems = [...groups.needs, ...groups.active, ...groups.queued];
  const liveKeys: readonly TaskStatusKey[] = liveItems.map((it) => taskStatusKey(it.task.state));
  const topKey = aggregate(liveKeys);
  const needsHeading = labelOf("bot.needs_owner");

  const summaryParts = [
    groups.needs.length > 0 ? `${groups.needs.length} 项${needsHeading}` : "",
    groups.active.length > 0 ? `${groups.active.length} 项进行中` : "",
    groups.queued.length > 0 ? `${groups.queued.length} 项排队` : "",
  ].filter(Boolean);
  const summaryLine = summaryParts.join(" · ");

  if (error !== null) {
    return (
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-4 px-6 py-6" data-testid="lanes-board">
        <div
          role="alert"
          className="bg-surface shadow-surface flex flex-col items-start gap-3 rounded-xl px-5 py-4"
          data-testid="lanes-error"
        >
          <p className="text-ui m-0">{error.message}</p>
          <p className="text-ui text-muted m-0">{error.nextStep}</p>
          {onRetryLoad !== undefined && (
            <Button size="sm" variant="tertiary" onPress={onRetryLoad}>
              重试
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6 px-6 py-6" data-testid="lanes-board">
        {[needsHeading, "进行中"].map((heading) => (
          <BoardSection key={heading} title={heading}>
            <ul className="lanes-rows m-0 list-none p-0">
              {[0, 1, 2].map((i) => (
                <li key={i} className="flex items-center gap-3 px-4 py-3.5">
                  <div className="flex flex-1 flex-col gap-2">
                    <Skeleton className="h-4 w-[38%] rounded-md" />
                    <Skeleton className="h-3 w-[56%] rounded-md" />
                  </div>
                  <Skeleton className="h-7 w-[60px] rounded-lg" />
                </li>
              ))}
            </ul>
          </BoardSection>
        ))}
      </div>
    );
  }

  const dispatchAction =
    onDispatch !== undefined ? (
      stale ? (
        <StaleActionButton
          label="派发"
          stale
          staleReason={`${labelOf("core.disconnected")}，暂时无法派发`}
          testId="lanes-dispatch-btn"
          onPress={() => undefined}
        />
      ) : (
        <Button size="sm" variant="primary" data-testid="lanes-dispatch-btn" onPress={onDispatch}>
          <Icon name="plus" />
          派发
        </Button>
      )
    ) : undefined;

  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6 px-6 py-6" data-testid="lanes-board">
      <div className="flex items-center justify-between gap-3 px-1">
        <div className="min-w-0 flex-1">
          {summaryLine.length > 0 && (
            <p className="text-ui text-muted m-0 tabular-nums" data-testid="lanes-summary">
              {summaryLine}
            </p>
          )}
        </div>
        <div className="flex flex-none items-center gap-2">
          {!stale && liveKeys.length > 0 && (
            <Tooltip delay={200}>
              <Tooltip.Trigger
                aria-label={[counter("tasks", liveKeys.length), topKey !== null ? labelOf(topKey) : ""]
                  .filter(Boolean)
                  .join("，")}
              >
                <span data-testid="lanes-title-capsule">
                  <StatusCapsule statuses={liveKeys} counter="tasks" />
                </span>
              </Tooltip.Trigger>
              <Tooltip.Content>{summaryLine}</Tooltip.Content>
            </Tooltip>
          )}
          {liveItems.length > 0 && dispatchAction}
        </div>
      </div>

      {liveItems.length === 0 && (
        <EmptyPoem line={LANES_EMPTY_POEM} source={LANES_EMPTY_SOURCE} action={dispatchAction} />
      )}

      {groups.needs.length > 0 && (
        <BoardSection title={needsHeading}>
          <ul className="lanes-rows m-0 list-none p-0">
            {groups.needs.map((item) => (
              <TaskBoardRow
                key={item.task.id}
                item={item}
                stale={stale}
                {...(onOpenTask !== undefined ? { onOpenTask } : {})}
                {...(onRetryTask !== undefined ? { onRetryTask } : {})}
              />
            ))}
          </ul>
        </BoardSection>
      )}

      {groups.active.length > 0 && (
        <BoardSection title="进行中">
          <ul className="lanes-rows m-0 list-none p-0">
            {groups.active.map((item) => (
              <TaskBoardRow
                key={item.task.id}
                item={item}
                stale={stale}
                {...(onOpenTask !== undefined ? { onOpenTask } : {})}
                {...(onRetryTask !== undefined ? { onRetryTask } : {})}
              />
            ))}
          </ul>
        </BoardSection>
      )}

      {groups.queued.length > 0 && (
        <BoardSection title="排队">
          <ul className="lanes-rows m-0 list-none p-0">
            {groups.queued.map((item) => (
              <TaskBoardRow
                key={item.task.id}
                item={item}
                stale={stale}
                {...(onOpenTask !== undefined ? { onOpenTask } : {})}
                {...(onRetryTask !== undefined ? { onRetryTask } : {})}
              />
            ))}
          </ul>
        </BoardSection>
      )}

      {groups.ended.length > 0 && (
        <BoardSection title="今天结束">
          <ul className="lanes-rows m-0 list-none p-0">
            {groups.ended.map((item) => (
              <TaskBoardRow
                key={item.task.id}
                item={item}
                stale={stale}
                {...(onOpenTask !== undefined ? { onOpenTask } : {})}
                {...(onRetryTask !== undefined ? { onRetryTask } : {})}
              />
            ))}
          </ul>
        </BoardSection>
      )}
    </div>
  );
}
