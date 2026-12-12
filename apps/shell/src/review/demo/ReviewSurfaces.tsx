import { useState, type ReactNode } from "react";

import { TerminalTaskCard } from "../../lanes/index.ts";
import { AwaitingMergeView } from "../AwaitingMergeView.tsx";
import { FinalizeView } from "../FinalizeMergeViews.tsx";
import { ReviewScreen } from "../ReviewScreen.tsx";
import { DiscardDialog, SendBackPanel } from "../SendBackDiscard.tsx";
import { UnknownOutcomeView } from "../UnknownOutcomeView.tsx";
import type { WorkSurfaceStateId } from "../work-surface-states.ts";
import {
  DEMO_EVIDENCE,
  DEMO_EVIDENCE_FAILED,
  DEMO_FINALIZE_CONFLICT_STEPS,
  DEMO_FINALIZE_STEPS,
  DEMO_PR,
  DEMO_PR_FAILED,
  DEMO_UNKNOWN_ARCHIVE_EVIDENCE,
  DEMO_UNKNOWN_EVIDENCE,
} from "./fixtures-review.ts";
import { DEMO_NOW_ISO, DEMO_TASKS } from "./fixtures-tasks.ts";

const noop = () => undefined;

const reviewBase = {
  repoLabel: "talktalk",
  agentName: "Codex",
  onAccept: noop,
  onOpenSendBack: noop,
  onOpenDiscard: noop,
} as const;

/** The discard alert over the review, closable and reopenable (modal-dialogs.spec.ts). */
function DiscardDemo() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <ReviewScreen
        {...reviewBase}
        task={DEMO_TASKS.review}
        bundle={DEMO_EVIDENCE}
        onOpenDiscard={() => setOpen(true)}
      />
      <DiscardDialog
        open={open}
        taskId={DEMO_TASKS.review.id}
        changeId="add-approval-relay"
        branch="change/add-approval-relay"
        unmergedCommitCount={3}
        filesChanged={9}
        addedLines={221}
        removedLines={44}
        onConfirmDiscard={noop}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}

export const REVIEW_STATES: Record<WorkSurfaceStateId<"review">, () => ReactNode> = {
  verifying: () => <ReviewScreen {...reviewBase} task={DEMO_TASKS.verifying} bundle={DEMO_EVIDENCE} />,
  review: () => <ReviewScreen {...reviewBase} task={DEMO_TASKS.review} bundle={DEMO_EVIDENCE} />,
  "send-back": () => (
    <ReviewScreen
      {...reviewBase}
      task={DEMO_TASKS.review}
      bundle={DEMO_EVIDENCE}
      footerExtraSlot={
        <SendBackPanel
          taskId={DEMO_TASKS.review.id}
          agentName="Codex"
          initialNote="补上边界异常场景的测试用例"
          onSendBack={noop}
          onCancel={noop}
        />
      }
    />
  ),
  discard: () => <DiscardDemo />,
  finalizing: () => (
    <FinalizeView
      task={DEMO_TASKS.finalizing}
      repoLabel="talktalk"
      acceptedAt={DEMO_NOW_ISO}
      steps={DEMO_FINALIZE_STEPS}
    />
  ),
  "awaiting-merge": () => (
    <AwaitingMergeView task={DEMO_TASKS.awaitingMerge} repoLabel="talktalk" pr={DEMO_PR} onOpenPr={noop} />
  ),
  "ci-failed": () => (
    <AwaitingMergeView
      task={DEMO_TASKS.ciFailed}
      repoLabel="talktalk"
      pr={DEMO_PR_FAILED}
      onOpenPr={noop}
      onSendBack={noop}
    />
  ),
  failed: () => (
    <div className="flex flex-col gap-4">
      <ReviewScreen {...reviewBase} task={DEMO_TASKS.failedTests} bundle={DEMO_EVIDENCE_FAILED} />
      <TerminalTaskCard task={DEMO_TASKS.failedTests} onRetry={noop} onDiscard={noop} />
    </div>
  ),
  stale: () => <ReviewScreen {...reviewBase} task={DEMO_TASKS.review} bundle={DEMO_EVIDENCE} stale />,
  "merge-conflict": () => (
    <FinalizeView
      task={DEMO_TASKS.mergeConflict}
      repoLabel="talktalk"
      steps={DEMO_FINALIZE_CONFLICT_STEPS}
      onOpenLane={noop}
      onSendBack={noop}
    />
  ),
  done: () => <AwaitingMergeView task={DEMO_TASKS.done} repoLabel="talktalk" pr={DEMO_PR} onOpenPr={noop} />,
};

const unknownBase = { repoLabel: "talktalk", agentName: "Codex", onResolve: noop } as const;

export const OUTCOME_UNKNOWN_STATES: Record<WorkSurfaceStateId<"outcome-unknown">, () => ReactNode> = {
  unknown: () => <UnknownOutcomeView {...unknownBase} task={DEMO_TASKS.unknownLost} evidence={DEMO_UNKNOWN_EVIDENCE} />,
  mark: () => (
    <UnknownOutcomeView
      {...unknownBase}
      task={DEMO_TASKS.unknownLost}
      evidence={DEMO_UNKNOWN_EVIDENCE}
      initialPanel="mark"
    />
  ),
  redispatch: () => (
    <UnknownOutcomeView
      {...unknownBase}
      task={DEMO_TASKS.unknownLost}
      evidence={DEMO_UNKNOWN_EVIDENCE}
      initialPanel="redispatch"
    />
  ),
  archive: () => (
    <UnknownOutcomeView {...unknownBase} task={DEMO_TASKS.unknownArchive} evidence={DEMO_UNKNOWN_ARCHIVE_EVIDENCE} />
  ),
  "lane-host-lost": () => (
    <UnknownOutcomeView {...unknownBase} task={DEMO_TASKS.unknownHost} evidence={DEMO_UNKNOWN_EVIDENCE} />
  ),
};
