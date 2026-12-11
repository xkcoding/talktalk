import { Button, Card } from "@heroui/react";
import type { TaskId } from "@talktalk/protocol";
import type { ReactNode } from "react";

import { StaleActionButton } from "../app/StaleActionButton.tsx";
import { Icon } from "../icons/Icon.tsx";
import { labelOf, StatusIndicator } from "../status/index.ts";
import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";
import { taskReasonCode, type TaskProjectionRow } from "./board-model.ts";

export interface TerminalTaskCardProps {
  readonly task: TaskProjectionRow;
  readonly stale?: boolean;
  readonly busy?: boolean;
  readonly questionSlot?: ReactNode;
  readonly onRetry?: (taskId: TaskId) => void;
  readonly onDiscard?: (taskId: TaskId) => void;
}

export type TerminalTaskAction = "retry" | "discard" | "answer_question";

export function allowedTerminalTaskActions(
  task: Pick<TaskProjectionRow, "state" | "reason">,
): readonly TerminalTaskAction[] {
  if (task.state === "failed") {
    return task.reason === "pr_closed" ? ["retry", "discard"] : ["retry"];
  }
  if (task.state === "blocked") {
    return task.reason === "owner_input" ? ["answer_question"] : [];
  }
  return [];
}

/** Issue exactly one `task.retry` command per task via CommandClient. */
export function submitTaskRetry(client: Pick<CommandClient, "issue">, taskId: TaskId): Promise<CommandOutcome> {
  return client.issue("task.retry", { taskId }, { controlKey: `task.retry:${taskId}` });
}

export function TerminalTaskCard({
  task,
  stale = false,
  busy = false,
  questionSlot,
  onRetry,
  onDiscard,
}: TerminalTaskCardProps) {
  const actions = allowedTerminalTaskActions(task);
  const staleReason = `${labelOf("core.disconnected")}，暂时无法操作`;
  const changeLabel = task.changeId ?? task.title;

  const failedReason = task.state === "failed" ? taskReasonCode("failed", task.reason) : undefined;
  const blockedReason = task.state === "blocked" ? taskReasonCode("blocked", task.reason) : undefined;

  const indicator =
    task.state === "failed" ? (
      <StatusIndicator
        status="task.failed"
        placement="row"
        {...(failedReason !== undefined ? { reason: failedReason } : {})}
      />
    ) : task.state === "blocked" ? (
      <StatusIndicator
        status="task.blocked"
        placement="row"
        {...(blockedReason !== undefined ? { reason: blockedReason } : {})}
      />
    ) : (
      <StatusIndicator status="task.cancelled" placement="row" />
    );

  return (
    <Card
      className="gap-3 p-4"
      data-testid="terminal-task-card"
      data-task-state={task.state}
      data-task-reason={task.reason ?? ""}
    >
      <Card.Header className="flex-row items-center justify-between gap-2 p-0">
        <Card.Title className="truncate">{changeLabel}</Card.Title>
        {indicator}
      </Card.Header>

      {task.state === "blocked" && task.reason === "owner_input" && questionSlot !== undefined && (
        <Card.Content className="p-0" data-testid="blocked-question-slot">
          {questionSlot}
        </Card.Content>
      )}

      {(actions.includes("retry") || actions.includes("discard")) && (
        <Card.Footer className="flex-row items-center justify-end gap-2 p-0 pt-1">
          {actions.includes("discard") &&
            onDiscard !== undefined &&
            (stale ? (
              <StaleActionButton
                label="放弃"
                stale
                staleReason={staleReason}
                testId="terminal-discard-btn"
                onPress={() => undefined}
              />
            ) : (
              <Button
                size="sm"
                variant="ghost"
                className="min-h-[28px]"
                data-testid="terminal-discard-btn"
                onPress={() => onDiscard(task.id)}
              >
                放弃
              </Button>
            ))}

          {actions.includes("retry") &&
            onRetry !== undefined &&
            (stale ? (
              <StaleActionButton
                label="重试"
                stale
                staleReason={staleReason}
                testId="terminal-retry-btn"
                onPress={() => undefined}
              />
            ) : (
              <Button
                size="sm"
                variant="primary"
                className="min-h-[28px]"
                isPending={busy}
                data-testid="terminal-retry-btn"
                onPress={() => onRetry(task.id)}
              >
                <Icon name="rotate-ccw" size={14} />
                重试
              </Button>
            ))}
        </Card.Footer>
      )}
    </Card>
  );
}
