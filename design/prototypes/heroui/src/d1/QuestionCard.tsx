/* Question card (D1): an agent's informational question, answered by the owner and routed back to the same lane
 * (overview §6 "Agent asks a question" → task.blocked(owner_input), attention kind `question`, DP-07).
 * Distinct from the approval card: no risk tier, no allow / deny — it asks for information, not permission.
 * States: proposed entity `question` (G-14, src/status/proposed.ts) — pending card · sending · answered receipt ·
 * superseded receipt (task ended) · delivery_failed (manual 重新发送). */
import { useState } from "react";
import { Avatar, Button, Card, TextArea, ToggleButton } from "@heroui/react";
import { StatusIndicator } from "../status";
import { KeyHint } from "../App";

export type Question = { agent: string; mono: string; lane: string; time: string; text: string; context?: string; options?: string[]; answeredAt?: string; answer?: string };
export type QuestionState = "pending" | "sending" | "answered" | "superseded" | "delivery_failed";

export const Q_COPY = {
  answer: "发送回答",
  placeholder: (agent: string, active: boolean) => (active ? `回答 ${agent}，⌘↩ 发送` : `回答 ${agent}`),
  routeBack: "回答会送回同一任务；这是信息性问题，不是授权。",
  retry: "重新发送",
};

/** `accent`: false while an approval card is pending in the same view — its 允许一次 stays the only accent (ADR 0002 §2.6). */
export function QuestionCard({ q, state, onAnswer, active = true, accent = true, initialChoice = null }: { q: Question; state: QuestionState; onAnswer?: (answer: string) => void; active?: boolean; accent?: boolean; initialChoice?: string | null }) {
  const [choice, setChoice] = useState<string | null>(initialChoice);
  const [text, setText] = useState("");
  const answer = [choice, text.trim()].filter(Boolean).join("。");

  if (state === "answered" || state === "superseded") {
    return (
      <div className="flex flex-col gap-1 py-1 text-ui" tabIndex={0} role="status" aria-label={`${q.agent} › ${q.lane}`}>
        <span className="flex min-w-0 items-center gap-2">
          {state === "answered" ? (
            <StatusIndicator status="question.answered" placement="label" />
          ) : (
            <StatusIndicator status="question.superseded" placement="row" reason="question.superseded.task_ended" />
          )}
          <span className="min-w-0 truncate">{q.text}</span>
          <span className="ml-auto flex-none tabular-nums text-muted">
            {q.agent} · {q.answeredAt ?? q.time}
          </span>
        </span>
        {state === "answered" && q.answer && <span className="pl-[22px] text-muted">“{q.answer}”</span>}
      </div>
    );
  }

  const sending = state === "sending";
  return (
    <Card className="gap-3" role="article" aria-label={`${q.agent} › ${q.lane}`} data-active={active || undefined}>
      <Card.Header className="flex-row items-center gap-2">
        <Avatar size="sm">
          <Avatar.Fallback>{q.mono}</Avatar.Fallback>
        </Avatar>
        <Card.Title>
          {q.agent} › {q.lane}
        </Card.Title>
        <span className="ml-auto flex items-center gap-2 text-caption">
          <StatusIndicator status={state === "delivery_failed" ? "question.delivery_failed" : sending ? "question.sending" : "question.pending"} placement="label" />
          <time className="text-caption text-muted">{q.time}</time>
        </span>
      </Card.Header>
      <Card.Content className="gap-2">
        <p className="m-0 text-msg">{q.text}</p>
        {q.context && <Card.Description>{q.context}</Card.Description>}
      </Card.Content>
      <Card.Footer className="flex-col items-stretch gap-3">
        {q.options && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="可选回答">
            {q.options.map((o) => (
              <ToggleButton key={o} size="sm" isSelected={choice === o} isDisabled={sending} onChange={(on) => setChoice(on ? o : null)}>
                {o}
              </ToggleButton>
            ))}
          </div>
        )}
        <TextArea aria-label={Q_COPY.placeholder(q.agent, active)} placeholder={Q_COPY.placeholder(q.agent, active)} rows={2} value={text} onChange={(e) => setText(e.target.value)} disabled={sending} className="text-ui" />
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 text-caption text-muted">
            {state === "delivery_failed" ? <StatusIndicator status="question.delivery_failed" placement="row" reason="question.delivery_failed.agent_disconnected" /> : Q_COPY.routeBack}
          </span>
          <Button variant={accent ? "primary" : "tertiary"} size="sm" isPending={sending} isDisabled={!sending && !answer && state !== "delivery_failed"} onPress={() => onAnswer?.(answer)}>
            {state === "delivery_failed" ? Q_COPY.retry : Q_COPY.answer}
            {!sending && active && <KeyHint keys={["command", "enter"]} light={accent} />}
          </Button>
        </div>
      </Card.Footer>
    </Card>
  );
}
