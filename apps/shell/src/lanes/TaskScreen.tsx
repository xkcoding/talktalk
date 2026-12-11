import { Button } from "@heroui/react";
import type { Row, TaskId } from "@talktalk/protocol";
import { useMemo, useState, type ReactNode } from "react";

import { submitApprovalCommand } from "../approval/submit.ts";
import { Icon } from "../icons/Icon.tsx";
import {
  AwaitingMergeView,
  DiscardDialog,
  FinalizeView,
  ReviewScreen,
  SendBackPanel,
  submitResolveUnknown,
  submitTaskAccept,
  submitTaskDiscard,
  submitTaskOpenPr,
  submitTaskSendBack,
  UnknownOutcomeView,
} from "../review/index.ts";
import { outcomeOf } from "../settings/outcome.ts";
import { LaneDetail } from "./LaneDetail.tsx";
import { commandsOf, rowsOf, useTopicRows, type WorkSurfaceChannel } from "./use-topic-rows.ts";
import {
  approvalCards,
  evidenceBundle,
  finalizeSteps,
  prSummary,
  taskById,
  unknownEvidence,
} from "./work-surface-rows.ts";

/** Task states whose screen is the review (evidence, acceptance, send back, discard). */
const REVIEW_STATES = new Set(["verifying", "awaiting_review", "finalizing"]);

function WithBack({ onBack, children }: { readonly onBack: () => void; readonly children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-3 px-6 py-6">
      <div>
        <Button size="sm" variant="ghost" data-testid="task-back" onPress={onBack}>
          <Icon name="arrow-left" />
          任务
        </Button>
      </div>
      {children}
    </div>
  );
}

export interface TaskScreenProps {
  readonly channel: WorkSurfaceChannel;
  readonly rows: readonly Row[];
  readonly taskId: TaskId;
  readonly stale: boolean;
  readonly onBack: () => void;
}

/**
 * One task, on the screen its state calls for (findings 6 and 7): review with send back and
 * discard, merge waiting with PR and CI actions, outcome unknown with mark and re-dispatch, a
 * finalize conflict, or the lane detail for everything else.
 */
export function TaskScreen({ channel, rows, taskId, stale, onBack }: TaskScreenProps) {
  const commands = useMemo(() => commandsOf(channel), [channel]);
  const taskRows = useTopicRows(channel, [`steps:${taskId}`, `evidence:${taskId}`]);
  // A panel belongs to the task state it was opened in (review round 2, new #1).
  const [opened, setOpened] = useState<{ readonly kind: "send-back" | "discard"; readonly inState: string } | null>(
    null,
  );
  const task = taskById(rows, taskId);
  // Send back and discard exist only while the task awaits review; once it moves on (finalizing,
  // running after a send back, ...) an open panel or dialog is dropped, never confirmed later.
  if (opened !== null && opened.inState !== task?.state) setOpened(null);
  if (task === undefined) return null;
  const canReject = task.state === "awaiting_review";
  const panel = opened !== null && canReject ? opened.kind : "none";
  const setPanel = (kind: "none" | "send-back" | "discard") =>
    setOpened(kind === "none" ? null : { kind, inState: task.state });
  const agentName = rowsOf(rows, "agent").find((a) => a.id === task.instanceId)?.label ?? "";
  const repoLabel = rowsOf(rows, "repo").find((r) => r.id === task.repoId)?.label ?? "";
  const steps = rowsOf(taskRows, "step").toSorted((a, b) => a.ordinal - b.ordinal);
  // No command is queued while the core is unreachable; the controls show the stale reason.
  const openLane = () => {
    if (!stale) void commands.issue("task.openLane", { taskId }, { controlKey: `task.openLane:${taskId}` });
  };
  const sendBack = async (args: { readonly taskId: TaskId; readonly note: string }) => {
    if ((await submitTaskSendBack(commands, args)).ok) setPanel("none");
  };

  if (REVIEW_STATES.has(task.state)) {
    return (
      <>
        <ReviewScreen
          task={task}
          repoLabel={repoLabel}
          agentName={agentName}
          bundle={evidenceBundle(taskRows, task)}
          stale={stale}
          onBack={onBack}
          onOpenLane={openLane}
          onAccept={(args) => void submitTaskAccept(commands, args)}
          {...(canReject
            ? { onOpenSendBack: () => setPanel("send-back"), onOpenDiscard: () => setPanel("discard") }
            : {})}
          {...(panel === "send-back"
            ? {
                footerExtraSlot: (
                  <SendBackPanel
                    taskId={task.id}
                    agentName={agentName}
                    stale={stale}
                    onSendBack={sendBack}
                    onCancel={() => setPanel("none")}
                  />
                ),
              }
            : {})}
        />
        <DiscardDialog
          open={panel === "discard"}
          taskId={task.id}
          changeId={task.changeId ?? task.title}
          {...(task.branch !== undefined ? { branch: task.branch } : {})}
          stale={stale}
          onCancel={() => setPanel("none")}
          onConfirmDiscard={async (args) => {
            const outcome = await submitTaskDiscard(commands, args);
            if (outcome.ok) setPanel("none");
            return outcomeOf(outcome);
          }}
        />
      </>
    );
  }

  const pr = prSummary(task);
  if (task.state === "awaiting_merge" && pr !== null) {
    return (
      <WithBack onBack={onBack}>
        <AwaitingMergeView
          task={task}
          repoLabel={repoLabel}
          pr={pr}
          stale={stale}
          onOpenPr={async (args) => {
            await submitTaskOpenPr(commands, args);
          }}
          {...(task.reason === "ci_failed" ? { onSendBack: sendBack } : {})}
        />
      </WithBack>
    );
  }

  if (task.state === "outcome_unknown") {
    return (
      <WithBack onBack={onBack}>
        <UnknownOutcomeView
          task={task}
          repoLabel={repoLabel}
          agentName={agentName}
          evidence={unknownEvidence(steps)}
          stale={stale}
          onViewRecords={openLane}
          onResolve={async (args) => outcomeOf(await submitResolveUnknown(commands, args))}
        />
      </WithBack>
    );
  }

  if (task.state === "blocked" && task.reason === "merge_conflict") {
    return (
      <WithBack onBack={onBack}>
        <FinalizeView
          task={task}
          repoLabel={repoLabel}
          steps={finalizeSteps(steps)}
          stale={stale}
          onOpenLane={openLane}
          onSendBack={sendBack}
        />
      </WithBack>
    );
  }

  return (
    <LaneDetail
      task={task}
      repoLabel={repoLabel}
      agentName={agentName}
      steps={steps}
      approvals={approvalCards(rows, taskId)}
      stale={stale}
      onBack={onBack}
      onOpenLane={openLane}
      onApprovalCommand={(command) => submitApprovalCommand(commands, command)}
      onCancelTask={(id) => void commands.issue("task.cancel", { taskId: id }, { controlKey: `task.cancel:${id}` })}
    />
  );
}
