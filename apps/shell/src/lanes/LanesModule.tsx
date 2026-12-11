import type { Topic, TaskId } from "@talktalk/protocol";
import { useMemo, useState } from "react";

import { ApprovalCard, QuestionCard, submitQuestionAnswer, submitQuestionResend } from "../approval/index.ts";
import { submitApprovalCommand } from "../approval/submit.ts";
import { submitTaskDispatch } from "./dispatch-model.ts";
import { DispatchSheet } from "./DispatchSheet.tsx";
import { LanesBoard } from "./LanesBoard.tsx";
import { NeedsYou } from "./NeedsYou.tsx";
import { TaskScreen } from "./TaskScreen.tsx";
import { submitTaskRetry } from "./TerminalTaskCard.tsx";
import { commandsOf, rowsOf, useTopicRows, type WorkSurfaceChannel } from "./use-topic-rows.ts";
import { approvalCards, boardItems, dispatchOptions, needsYouCount, questionCard } from "./work-surface-rows.ts";

const LANES_TOPICS: readonly Topic[] = [
  "tasks",
  "attention",
  "approvals",
  "questions",
  "agents",
  "repos",
  "templates",
  "credentials",
];

const NO_CHANGES: readonly string[] = [];

type LanesRoute =
  | { readonly view: "board" }
  | { readonly view: "dispatch" }
  | { readonly view: "task"; readonly taskId: TaskId };

export interface LanesModuleProps {
  readonly channel: WorkSurfaceChannel;
  readonly stale: boolean;
  /** The destination's home list: 等你处理 (needs-you items) or 任务 (the lanes board). */
  readonly home: "needs-you" | "board";
  /** OpenSpec change ids offered by the dispatch sheet; without them the board offers no dispatch (D1: dispatch starts in a conversation). */
  readonly changes?: readonly string[];
}

/** The 等你处理 and 任务 destinations: the home list, a task's detail or review, and dispatch. */
export function LanesModule({ channel, stale, home, changes = NO_CHANGES }: LanesModuleProps) {
  const rows = useTopicRows(channel, LANES_TOPICS);
  const commands = useMemo(() => commandsOf(channel), [channel]);
  const [route, setRoute] = useState<LanesRoute>({ view: "board" });
  const toBoard = () => setRoute({ view: "board" });

  if (route.view === "task") {
    return <TaskScreen channel={channel} rows={rows} taskId={route.taskId} stale={stale} onBack={toBoard} />;
  }

  if (route.view === "dispatch") {
    const options = dispatchOptions(rows);
    return (
      <div className="mx-auto w-full max-w-[880px] px-6 py-6">
        <DispatchSheet
          repos={options.repos}
          changes={changes}
          agents={options.agents}
          templates={options.templates}
          // The core runs the preflight on `task.dispatch` and refuses with a typed error.
          preflight={{ ok: true }}
          stale={stale}
          onCancel={toBoard}
          onDispatch={(args) => {
            const send = async () => {
              const outcome = await submitTaskDispatch(commands, args);
              if (outcome.ok) toBoard();
            };
            void send();
          }}
        />
      </div>
    );
  }

  if (home === "board") {
    return (
      <LanesBoard
        items={boardItems(rows)}
        stale={stale}
        onOpenTask={(taskId) => setRoute({ view: "task", taskId })}
        onRetryTask={(taskId) => void submitTaskRetry(commands, taskId)}
        {...(changes.length > 0 ? { onDispatch: () => setRoute({ view: "dispatch" }) } : {})}
      />
    );
  }

  const cards = approvalCards(rows);
  return (
    <NeedsYou
      // Answered and superseded items stay as receipts for as long as the core keeps them in the topic.
      items={rowsOf(rows, "attention")}
      coreCount={needsYouCount(rows)}
      stale={stale}
      onOpenRoute={(r) => {
        if ("taskId" in r) setRoute({ view: "task", taskId: r.taskId });
      }}
      renderApprovalCard={(item) => {
        const card = cards.find((c) => c.attentionId === item.id);
        return card === undefined ? null : (
          <ApprovalCard
            projection={card}
            stale={stale}
            onCommand={(command) => submitApprovalCommand(commands, command)}
          />
        );
      }}
      renderQuestionCard={(item) => {
        const card = questionCard(rows, item.id);
        return card === null ? null : (
          <QuestionCard
            projection={card}
            stale={stale}
            onCommand={(command) =>
              void (command.kind === "answer"
                ? submitQuestionAnswer(commands, command.attentionId, command.answer)
                : submitQuestionResend(commands, command.questionId))
            }
          />
        );
      }}
    />
  );
}
