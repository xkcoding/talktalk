import type { ReactNode } from "react";

import { ApprovalCard, QuestionCard } from "../../approval/index.ts";
import { DispatchSheet, LaneDetail, NeedsYou, TerminalTaskCard } from "../../lanes/index.ts";
import { LanesDemo } from "../../lanes/LanesDemo.tsx";
import type { WorkSurfaceStateId } from "../work-surface-states.ts";
import {
  DEMO_APPROVAL_PENDING,
  DEMO_APPROVAL_RECEIPTS,
  DEMO_NEEDS_YOU_ITEMS,
  DEMO_QUESTION_ANSWERED,
  DEMO_QUESTION_PENDING,
} from "./fixtures-decisions.ts";
import { DEMO_DISPATCH } from "./fixtures-settings.ts";
import { DEMO_NOW_MS, DEMO_STEPS, DEMO_STEPS_FAILED, DEMO_TASKS } from "./fixtures-tasks.ts";

const noop = () => undefined;

// The six spec states of the board are the lanes demo's own `?state=` values (task 2.1).
const board = () => <LanesDemo mode="lanes-board" />;

export const LANES_BOARD_STATES: Record<WorkSurfaceStateId<"lanes-board">, () => ReactNode> = {
  ready: board,
  "first-use": board,
  empty: board,
  loading: board,
  offline: board,
  error: board,
  dispatch: () => (
    <DispatchSheet
      repos={DEMO_DISPATCH.repos}
      changes={DEMO_DISPATCH.changes}
      agents={DEMO_DISPATCH.agents}
      templates={DEMO_DISPATCH.templates}
      preflight={{ ok: true }}
      onDispatch={noop}
      onCancel={noop}
    />
  ),
};

const detailBase = {
  repoLabel: "talktalk",
  agentName: "Codex",
  nowMs: DEMO_NOW_MS,
  onBack: noop,
  onOpenLane: noop,
  onCancelTask: noop,
  onApprovalCommand: noop,
} as const;

export const LANE_DETAIL_STATES: Record<WorkSurfaceStateId<"lane-detail">, () => ReactNode> = {
  question: () => (
    <LaneDetail
      {...detailBase}
      task={DEMO_TASKS.question}
      steps={DEMO_STEPS}
      approvals={DEMO_APPROVAL_RECEIPTS}
      openDecisionSlot={<QuestionCard projection={DEMO_QUESTION_PENDING} onCommand={noop} initialChoice="keep" />}
    />
  ),
  answered: () => (
    <LaneDetail {...detailBase} task={DEMO_TASKS.running} steps={DEMO_STEPS} approvals={DEMO_APPROVAL_RECEIPTS} />
  ),
  approval: () => (
    <LaneDetail
      {...detailBase}
      task={DEMO_TASKS.approval}
      steps={DEMO_STEPS.slice(0, 2)}
      approvals={[DEMO_APPROVAL_PENDING, ...DEMO_APPROVAL_RECEIPTS.slice(0, 1)]}
    />
  ),
  running: () => <LaneDetail {...detailBase} task={DEMO_TASKS.running} steps={DEMO_STEPS} />,
  failed: () => (
    <div className="flex flex-col gap-4">
      <LaneDetail {...detailBase} task={DEMO_TASKS.failedTests} steps={DEMO_STEPS_FAILED} />
      <div className="mx-auto w-full max-w-[880px] px-6">
        <TerminalTaskCard task={DEMO_TASKS.failedTests} onRetry={noop} onDiscard={noop} />
      </div>
    </div>
  ),
};

function needsYou(stale: boolean, answered: boolean) {
  return (
    <NeedsYou
      coreCount={answered ? 4 : 5}
      items={DEMO_NEEDS_YOU_ITEMS}
      stale={stale}
      onOpenRoute={noop}
      renderApprovalCard={() => (
        <ApprovalCard projection={DEMO_APPROVAL_PENDING} onCommand={noop} stale={stale} active={!stale} />
      )}
      renderQuestionCard={() => (
        <QuestionCard
          projection={answered ? DEMO_QUESTION_ANSWERED : DEMO_QUESTION_PENDING}
          onCommand={noop}
          stale={stale}
          active={false}
          accent={false}
        />
      )}
    />
  );
}

export const NEEDS_YOU_STATES: Record<WorkSurfaceStateId<"needs-you">, () => ReactNode> = {
  ready: () => needsYou(false, false),
  answered: () => needsYou(false, true),
  empty: () => <NeedsYou coreCount={0} items={[]} onOpenRoute={noop} />,
  offline: () => needsYou(true, false),
};
