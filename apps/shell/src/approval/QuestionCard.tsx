import { Avatar, Button, Card, TextArea, ToggleButton } from "@heroui/react";
import type { AttentionId, Infer, QuestionId, QuestionRow, StateOf } from "@talktalk/protocol";
import { useState } from "react";

import { labelOf, type ReasonCode, type ReasonOf } from "../status/registry.ts";
import { StatusIndicator } from "../status/StatusIndicator.tsx";
import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";
import { KeyHint, StaleAction } from "./ApprovalCardParts.tsx";
import { formatClockHm, parseTimestampMs } from "./types.ts";

export type QuestionProjectionRow = Infer<typeof QuestionRow>;
export type QuestionStateKey = StateOf<"question">;
export type QuestionAnswerValue = NonNullable<QuestionProjectionRow["answer"]>;

export interface QuestionCardProjection {
  readonly question: QuestionProjectionRow;
  readonly attentionId: AttentionId;
  readonly agentName: string;
  readonly agentMono: string;
  readonly laneLabel: string;
  readonly changeId: string;
  readonly context?: string;
  readonly answeredAt?: string;
}

export type QuestionCommand =
  | { readonly kind: "answer"; readonly attentionId: AttentionId; readonly answer: QuestionAnswerValue }
  | { readonly kind: "resend"; readonly questionId: QuestionId };

export interface QuestionCardProps {
  readonly projection: QuestionCardProjection;
  readonly onCommand: (command: QuestionCommand) => void;
  readonly stale?: boolean;
  readonly active?: boolean;
  readonly accent?: boolean;
  readonly busy?: boolean;
  readonly initialChoice?: string | null;
}

export function questionReasonCode(
  state: "superseded",
  reason: string | undefined,
): ReasonOf<"question.superseded"> | undefined;
export function questionReasonCode(
  state: "delivery_failed",
  reason: string | undefined,
): ReasonOf<"question.delivery_failed"> | undefined;
export function questionReasonCode(state: QuestionStateKey, reason: string | undefined): ReasonCode | undefined;
export function questionReasonCode(state: QuestionStateKey, reason: string | undefined): ReasonCode | undefined {
  if (reason === undefined) return undefined;
  if (state === "superseded") {
    if (reason === "task_ended") return "question.superseded.task_ended";
    if (reason === "cleared") return "question.superseded.cleared";
  }
  if (state === "delivery_failed" && reason === "agent_disconnected") {
    return "question.delivery_failed.agent_disconnected";
  }
  return undefined;
}

export function composeQuestionAnswer(
  choiceId: string | null,
  freeText: string,
  options: QuestionProjectionRow["options"] = [],
): QuestionAnswerValue | null {
  const trimmed = freeText.trim();
  if (choiceId !== null && trimmed.length === 0) {
    return { optionId: choiceId };
  }
  if (choiceId !== null && trimmed.length > 0) {
    const label = options.find((o) => o.id === choiceId)?.label ?? choiceId;
    return { text: `${label}。${trimmed}` };
  }
  if (trimmed.length > 0) {
    return { text: trimmed };
  }
  return null;
}

export function formatQuestionAnswerText(
  answer: QuestionAnswerValue | undefined,
  options: QuestionProjectionRow["options"],
): string | null {
  if (answer === undefined) return null;
  if ("text" in answer) return answer.text;
  return options.find((o) => o.id === answer.optionId)?.label ?? answer.optionId;
}

export function submitQuestionAnswer(
  client: Pick<CommandClient, "issue">,
  attentionId: AttentionId,
  answer: QuestionAnswerValue,
): Promise<CommandOutcome> {
  return client.issue("attention.answer", { attentionId, answer }, { controlKey: `question.answer:${attentionId}` });
}

export function submitQuestionResend(
  client: Pick<CommandClient, "issue">,
  questionId: QuestionId,
): Promise<CommandOutcome> {
  return client.issue("question.resend", { questionId }, { controlKey: `question.resend:${questionId}` });
}

export function QuestionCard({
  projection,
  onCommand,
  stale = false,
  active = true,
  accent = true,
  busy = false,
  initialChoice = null,
}: QuestionCardProps) {
  const { question, attentionId, agentName, agentMono, laneLabel, changeId, context } = projection;
  const [choice, setChoice] = useState<string | null>(initialChoice);
  const [text, setText] = useState("");
  const [prevState, setPrevState] = useState(question.state);

  if (prevState !== question.state) {
    setPrevState(question.state);
    if (question.state === "superseded") {
      setChoice(null);
      setText("");
    }
  }

  const cardLabel = `${agentName} › ${laneLabel}`;
  const displayTime = formatClockHm(projection.answeredAt ?? question.since);
  const sinceMs = parseTimestampMs(question.since);

  if (question.state === "answered") {
    const answerDisplay = formatQuestionAnswerText(question.answer, question.options);
    return (
      <output
        className="approval-card__receipt text-ui flex-col items-start gap-1"
        tabIndex={-1}
        aria-label={cardLabel}
        data-testid="question-receipt"
        data-question-id={question.id}
        data-question-state="answered"
      >
        <span className="flex w-full min-w-0 items-center gap-2">
          <StatusIndicator status="question.answered" placement="label" />
          <span className="min-w-0 flex-1 truncate">{question.text}</span>
          <span className="text-caption text-muted flex-none tabular-nums">
            {agentName} · {changeId} · {displayTime}
          </span>
        </span>
        {answerDisplay !== null && answerDisplay.length > 0 && (
          <span className="text-caption text-muted pl-[22px]" data-testid="question-receipt-answer">
            “{answerDisplay}”
          </span>
        )}
      </output>
    );
  }

  if (question.state === "superseded") {
    const supersededReason = questionReasonCode("superseded", question.reason);
    return (
      <output
        className="approval-card__receipt text-ui"
        aria-label={cardLabel}
        inert
        data-testid="question-superseded"
        data-question-id={question.id}
        data-question-state="superseded"
        data-superseded="true"
      >
        <StatusIndicator
          status="question.superseded"
          placement="row"
          {...(supersededReason !== undefined ? { reason: supersededReason } : {})}
        />
        <span className="min-w-0 flex-1 truncate">{question.text}</span>
        <span className="text-caption text-muted flex-none tabular-nums">
          {agentName} · {changeId} · {displayTime}
        </span>
      </output>
    );
  }

  const isSending = question.state === "sending";
  const isBusy = isSending || busy;
  const isDeliveryFailed = question.state === "delivery_failed";
  const failedReason = questionReasonCode("delivery_failed", question.reason);
  const answer = composeQuestionAnswer(choice, text, question.options);
  const staleReason = `${labelOf("core.disconnected")}，暂时无法发送`;
  const placeholder = active ? `回答 ${agentName}，⌘↩ 发送` : `回答 ${agentName}`;

  const handleSubmit = () => {
    if (stale || isBusy) return;
    if (isDeliveryFailed) {
      onCommand({ kind: "resend", questionId: question.id });
      return;
    }
    if (answer === null) return;
    onCommand({ kind: "answer", attentionId, answer });
  };

  return (
    <article
      aria-label={cardLabel}
      aria-busy={isBusy || undefined}
      data-testid="question-card"
      data-question-id={question.id}
      data-question-state={question.state}
      data-active={active ? "true" : "false"}
    >
      <Card className="approval-card gap-3">
        <Card.Header className="flex-row items-center gap-2">
          <Avatar size="sm">
            <Avatar.Fallback>{agentMono}</Avatar.Fallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col">
            <Card.Title className="truncate">{cardLabel}</Card.Title>
            <span className="text-caption text-muted truncate font-mono" data-testid="question-change-id">
              {changeId}
            </span>
          </div>
          <span className="ml-auto flex flex-none items-center gap-2 text-caption">
            {isDeliveryFailed ? (
              <StatusIndicator
                status="question.delivery_failed"
                placement="label"
                {...(failedReason !== undefined ? { reason: failedReason } : {})}
              />
            ) : isSending ? (
              <StatusIndicator
                status="question.sending"
                placement="label"
                {...(sinceMs !== undefined ? { since: sinceMs } : {})}
              />
            ) : (
              <StatusIndicator status="question.pending" placement="label" />
            )}
            <time className="text-caption text-muted whitespace-nowrap tabular-nums">{displayTime}</time>
          </span>
        </Card.Header>

        <Card.Content className="gap-2">
          <p className="text-msg m-0" data-testid="question-text">
            {question.text}
          </p>
          {context !== undefined && context.length > 0 && <Card.Description>{context}</Card.Description>}
        </Card.Content>

        <Card.Footer className="flex-col items-stretch gap-3">
          {question.options.length > 0 && (
            <fieldset
              className="m-0 flex flex-wrap gap-2 border-0 p-0"
              aria-label="可选回答"
              data-testid="question-options"
            >
              {question.options.map((opt) => (
                <ToggleButton
                  key={opt.id}
                  size="sm"
                  isSelected={choice === opt.id}
                  isDisabled={isBusy || stale}
                  onChange={(on) => setChoice(on ? opt.id : null)}
                >
                  {opt.label}
                </ToggleButton>
              ))}
            </fieldset>
          )}

          <TextArea
            aria-label={placeholder}
            placeholder={placeholder}
            rows={2}
            value={text}
            disabled={isBusy || stale}
            data-testid="question-free-text"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.metaKey && e.key === "Enter") {
                e.preventDefault();
                handleSubmit();
              }
            }}
            className="text-ui"
          />

          <div className="flex flex-wrap items-center gap-2">
            <div className="text-caption text-muted min-w-0 flex-1">
              {isDeliveryFailed ? (
                <div role="alert" data-testid="question-delivery-alert">
                  <StatusIndicator
                    status="question.delivery_failed"
                    placement="row"
                    {...(failedReason !== undefined ? { reason: failedReason } : {})}
                  />
                </div>
              ) : (
                <span>回答会送回同一任务；这是信息性问题，不是授权。</span>
              )}
            </div>

            {stale ? (
              <StaleAction
                label={isDeliveryFailed ? "重新发送" : "发送回答"}
                reason={staleReason}
                variant={accent ? "primary" : "tertiary"}
                testId={isDeliveryFailed ? "question-resend-btn" : "question-submit-btn"}
              />
            ) : (
              <Button
                size="sm"
                variant={accent ? "primary" : "tertiary"}
                className="min-h-[28px]"
                isPending={isBusy}
                data-busy={isBusy ? "true" : undefined}
                isDisabled={!isBusy && !isDeliveryFailed && answer === null}
                data-testid={isDeliveryFailed ? "question-resend-btn" : "question-submit-btn"}
                onPress={handleSubmit}
              >
                {isBusy && (
                  <StatusIndicator
                    status="question.sending"
                    placement="icon"
                    {...(sinceMs !== undefined ? { since: sinceMs } : {})}
                  />
                )}
                {isDeliveryFailed ? "重新发送" : "发送回答"}
                {!isBusy && active && <KeyHint keys={["command", "enter"]} light={accent} />}
              </Button>
            )}
          </div>
        </Card.Footer>
      </Card>
    </article>
  );
}
