import { Button, Tooltip } from "@heroui/react";
import type { CommandArgs, TaskId } from "@talktalk/protocol";
import { useMemo, useState, type ReactNode } from "react";

import type { VisibleSubjectsRegistry } from "../app/visible-subjects.ts";
import { Icon } from "../icons/Icon.tsx";
import { taskStatusKey, type TaskProjectionRow } from "../lanes/board-model.ts";
import { useRegisterVisibleSubjects } from "../lanes/routing.ts";
import { labelOf, StatusIndicator } from "../status/index.ts";
import {
  buildTaskAcceptArgs,
  evaluateAcceptGating,
  initialAcceptState,
  reconcileAcceptState,
  toggleAcceptConfirmation,
} from "./accept-model.ts";
import { EvidenceChecklist } from "./EvidenceChecklist.tsx";
import type { ReviewEvidenceBundle } from "./types.ts";

import "./review.css";

export interface ReviewScreenProps {
  readonly task: TaskProjectionRow;
  readonly repoLabel: string;
  readonly agentName: string;
  readonly bundle: ReviewEvidenceBundle | null;
  readonly stale?: boolean;
  readonly acceptBusy?: boolean;
  readonly initialConfirmedIds?: readonly string[];
  readonly statusNotice?: string | null;
  readonly evidenceError?: { readonly message: string; readonly nextStep: string } | null;
  readonly diffSlot?: ReactNode;
  readonly footerExtraSlot?: ReactNode;
  readonly visibleSubjects?: VisibleSubjectsRegistry;
  readonly onBack?: () => void;
  readonly onOpenLane?: (taskId: TaskId) => void;
  readonly onAccept?: (args: CommandArgs<"task.accept">) => void;
  readonly onOpenSendBack?: () => void;
  readonly onOpenDiscard?: () => void;
}

const EMPTY_CONFIRMED: readonly string[] = [];

export function ReviewScreen({
  task,
  repoLabel,
  agentName,
  bundle,
  stale = false,
  acceptBusy = false,
  initialConfirmedIds = EMPTY_CONFIRMED,
  statusNotice = null,
  evidenceError = null,
  diffSlot,
  footerExtraSlot,
  visibleSubjects,
  onBack,
  onOpenLane,
  onAccept,
  onOpenSendBack,
  onOpenDiscard,
}: ReviewScreenProps) {
  const currentCandidateSha = bundle?.evidence.candidate.candidateSha ?? null;
  const [acceptState, setAcceptState] = useState(() => initialAcceptState(currentCandidateSha, initialConfirmedIds));

  // Drop confirmations immediately when the projection reports a new candidate or verifying.
  const reconciled = reconcileAcceptState(acceptState, currentCandidateSha, task.state);
  if (reconciled !== acceptState) {
    setAcceptState(reconciled);
  }

  const subjects = useMemo(() => [{ entity: "task" as const, id: task.id }], [task.id]);
  useRegisterVisibleSubjects(visibleSubjects, subjects);

  const staleReason = `${labelOf("core.disconnected")}，暂时不能验收`;
  const gating = evaluateAcceptGating({
    taskState: task.state,
    bundle,
    confirmedIds: reconciled.confirmedIds,
    stale,
    staleReason,
  });

  const changeLabel = task.changeId ?? task.title;
  const locked = task.state !== "awaiting_review" || stale;
  const activeNotice = statusNotice ?? reconciled.notice;

  const handleAccept = () => {
    if (!gating.canAccept || acceptBusy || bundle === null || onAccept === undefined) return;
    const args = buildTaskAcceptArgs(task.id, bundle, reconciled.confirmedIds);
    if (args !== null) onAccept(args);
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="review-screen" data-task-state={task.state}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6 px-6 py-6">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              {onBack !== undefined && (
                <Button size="sm" variant="ghost" onPress={onBack} data-testid="review-back">
                  <Icon name="arrow-left" size={14} />
                  任务
                </Button>
              )}
              <h2 className="text-title m-0 min-w-0 truncate">{changeLabel}</h2>
            </div>

            <div className="flex flex-none items-center gap-2">
              <StatusIndicator status={taskStatusKey(task.state)} placement="label" />
              {onOpenLane !== undefined && (
                <Button
                  size="sm"
                  variant="tertiary"
                  className="min-h-[28px]"
                  isDisabled={stale}
                  data-testid="review-open-lane"
                  onPress={() => onOpenLane(task.id)}
                >
                  <Icon name="terminal" size={14} />
                  打开终端
                </Button>
              )}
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
          </p>

          {activeNotice !== null && (
            <output className="bg-surface-secondary text-ui rounded-xl px-4 py-2.5" data-testid="review-state-notice">
              {activeNotice}
            </output>
          )}

          <EvidenceChecklist
            bundle={bundle}
            confirmedIds={reconciled.confirmedIds}
            locked={locked}
            evidenceError={evidenceError}
            onToggleConfirm={(itemId, confirmed) =>
              setAcceptState((prev) => toggleAcceptConfirmation(prev, itemId, confirmed))
            }
          />

          {diffSlot}
        </div>
      </div>

      {task.state === "awaiting_review" && (
        <footer
          className="border-separator bg-background flex flex-none flex-col gap-3 border-t px-5 py-3"
          data-testid="review-action-bar"
        >
          {footerExtraSlot ?? (
            <div className="flex flex-wrap items-center gap-2">
              <div className="text-ui text-muted min-w-0 flex-1" data-testid="review-accept-reason">
                {gating.reason ?? `自动修复已用 ${task.fixRounds.used}/${task.fixRounds.max} 轮`}
              </div>

              {onOpenDiscard !== undefined && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-[28px]"
                  isDisabled={stale}
                  data-testid="review-discard-btn"
                  onPress={onOpenDiscard}
                >
                  放弃
                </Button>
              )}

              {onOpenSendBack !== undefined &&
                (stale ? (
                  <Tooltip delay={150}>
                    <Tooltip.Trigger>
                      <Button
                        size="sm"
                        variant="tertiary"
                        className="min-h-[28px] opacity-55"
                        aria-disabled="true"
                        aria-label={`退回修改，${staleReason}`}
                        data-testid="review-sendback-btn"
                        onPress={() => undefined}
                      >
                        退回修改
                      </Button>
                    </Tooltip.Trigger>
                    <Tooltip.Content>{staleReason}</Tooltip.Content>
                  </Tooltip>
                ) : (
                  <Button
                    size="sm"
                    variant="tertiary"
                    className="min-h-[28px]"
                    data-testid="review-sendback-btn"
                    onPress={onOpenSendBack}
                  >
                    <Icon name="undo-2" size={14} />
                    退回修改
                  </Button>
                ))}

              {gating.canAccept ? (
                <Button
                  size="sm"
                  variant="primary"
                  className="min-h-[28px]"
                  isPending={acceptBusy}
                  data-testid="review-accept-btn"
                  onPress={handleAccept}
                >
                  验收
                </Button>
              ) : (
                <Tooltip delay={150}>
                  <Tooltip.Trigger>
                    <Button
                      size="sm"
                      variant="primary"
                      className="min-h-[28px] opacity-55"
                      aria-disabled="true"
                      aria-label={`验收，${gating.reason ?? ""}`}
                      data-testid="review-accept-btn"
                      onPress={() => undefined}
                    >
                      验收
                    </Button>
                  </Tooltip.Trigger>
                  <Tooltip.Content>{gating.reason}</Tooltip.Content>
                </Tooltip>
              )}
            </div>
          )}
        </footer>
      )}
    </div>
  );
}
