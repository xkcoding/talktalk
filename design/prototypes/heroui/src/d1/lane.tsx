/* D1 · Lane detail (design/screens/lane-detail/spec.md): one task's open decisions (approval card or question card,
 * the same components as the needs-you section and the conversation) above its timeline of agent events, trace steps
 * and receipts. `?state=question|answered|approval|running`. */
import { useState } from "react";
import { Button } from "@heroui/react";
import ld from "../../../../screens/lane-detail/content.json";
import ny from "../../../../screens/needs-you/content.json";
import { ApprovalCard, type ApprovalRequest } from "../App";
import type { ApprovalState } from "../../../shared/fixture";
import { RiskChip, StatusIndicator, type AnyStatusKey, type RiskId, type StatusKey } from "../status";
import { Icon } from "../icons";
import { Frame, KV, Rows, Section, minutesAgo, mount, pickState } from "./common";
import { QuestionCard, type Question, type QuestionState } from "./QuestionCard";

const STATES = ["question", "answered", "approval", "running"] as const;
type State = (typeof STATES)[number];
const state = pickState<State>(STATES, "question");
const L = ld.labels;
type StepKey = Extract<StatusKey, `step.${string}`>;
type Step = { title: string; result: string; took?: string; sinceMin?: number };
type Item =
  | { kind: "event"; at: string; text: string }
  | { kind: "trace"; at: string; title: string; took?: string; steps: Step[]; live?: boolean }
  | { kind: "approval"; at: string; result: string; command: string; risk: string; note?: string }
  | { kind: "question"; at: string };

function StepLine({ s }: { s: Step }) {
  return (
    <li className="flex items-center gap-3 py-1.5 pl-4 pr-4">
      <span className="min-w-0 flex-1 truncate text-ui">{s.title}</span>
      <span className="flex flex-none items-center gap-1.5 text-caption tabular-nums text-muted">
        {s.result === "step.fixed" ? (
          <>
            <StatusIndicator status="step.failed" placement="label" />
            <span aria-hidden="true">→</span>
            <StatusIndicator status="step.fixed" placement="label" />
          </>
        ) : s.result === "step.done" ? null : (
          <StatusIndicator status={s.result as StepKey} placement="label" since={s.sinceMin !== undefined ? minutesAgo(s.sinceMin) : undefined} />
        )}
        {s.took && <span>{s.took}</span>}
        {s.result === "step.done" && <StatusIndicator status="step.done" placement="icon" />}
      </span>
    </li>
  );
}

function TimelineItem({ it, question }: { it: Item; question: Question }) {
  return (
    <li className="grid grid-cols-[48px_1fr] gap-3 px-4 py-3">
      <time className="pt-px text-caption text-muted tabular-nums">{it.at}</time>
      <div className="min-w-0">
        {it.kind === "event" && <p className="m-0 text-ui">{it.text}</p>}
        {it.kind === "trace" && (
          <div className="flex flex-col gap-1">
            <div className="flex items-baseline gap-2">
              <span className="text-ui font-medium">{it.title}</span>
              {it.took && <span className="text-caption text-muted tabular-nums">用时 {it.took}</span>}
            </div>
            <ul className="m-0 -mx-4 list-none p-0">
              {it.steps.map((s) => (
                <StepLine key={s.title} s={s} />
              ))}
            </ul>
          </div>
        )}
        {it.kind === "approval" && (
          <div className="flex flex-col gap-1">
            <span className="flex min-w-0 flex-wrap items-center gap-2 text-ui">
              <StatusIndicator status={it.result as AnyStatusKey} placement="label" />
              <code className="min-w-0 truncate font-mono text-caption">{it.command}</code>
              <RiskChip risk={it.risk as RiskId} />
            </span>
            {it.note && <span className="text-ui text-muted">“{it.note}”</span>}
          </div>
        )}
        {it.kind === "question" && <QuestionCard q={question} state="answered" />}
      </div>
    </li>
  );
}

function Lane() {
  const m = ld.moments[state] as { task: string; reason?: string; sinceMin: number; live?: { title: string; steps: Step[] }; request?: ApprovalRequest };
  const [approval, setApproval] = useState<ApprovalState>("pending");
  const [question, setQuestion] = useState<QuestionState>("pending");
  const q = ny.question.q as Question;

  // The timeline as of this moment: before the push request (approval), or everything plus the answer and live trace.
  let items = ld.timeline as Item[];
  if (state === "approval") items = items.filter((i) => i.at < "13:20");
  if (state === "answered") items = [...items, { kind: "question", at: q.answeredAt! }];
  if (m.live) items = [...items, { kind: "trace", at: state === "answered" ? q.answeredAt! : "14:09", title: m.live.title, steps: m.live.steps, live: true }];

  const open =
    state === "question" ? (
      <QuestionCard q={q} state={question} onAnswer={() => setQuestion("answered")} initialChoice={q.options?.[1] ?? null} />
    ) : state === "approval" && m.request ? (
      <ApprovalCard state={approval} setState={setApproval} request={m.request} />
    ) : (
      <p className="m-0 px-1 text-ui text-muted">{L.openNone}</p>
    );

  return (
    <Frame
      nav="tasks"
      back={{ label: L.back, href: "lanes.html" }}
      title={ld.change}
      trailing={
        <>
          <StatusIndicator status={m.task as AnyStatusKey} placement="label" since={minutesAgo(m.sinceMin)} reason={m.reason as never} />
          <Button size="sm" variant="tertiary">
            <Icon name="terminal" />
            {L.openLane}
          </Button>
          <Button size="sm" variant="ghost">
            {L.cancel}
          </Button>
        </>
      }
    >
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6 px-6 py-6">
        <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-caption text-muted">
          <span>{ld.repo}</span>
          <span>{ld.agent}</span>
          <span className="inline-flex items-center gap-1">
            <Icon name="git-branch" size={14} />
            <span className="font-mono">{ld.branch}</span>
          </span>
          <span>{ld.attempt}</span>
        </p>
        <Section title={L.open} plain>
          {open}
        </Section>
        <Section title={L.timeline}>
          <Rows>
            {items.map((it, i) => (
              <TimelineItem key={i} it={it} question={q} />
            ))}
          </Rows>
        </Section>
        <Section title={L.mandate}>
          <div className="px-4 py-3">
            <KV rows={ld.mandate as [string, string][]} />
          </div>
        </Section>
      </div>
    </Frame>
  );
}

mount(Lane);
