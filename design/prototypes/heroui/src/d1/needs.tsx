/* D1 · Needs-you section (design/screens/needs-you/spec.md): the Slice 1 host for approval cards and question cards,
 * plus one row per other attention item (review, merge, unknown outcome) that opens its own screen.
 * Order: kind priority (needs_owner first); approvals before questions (approvals expire, questions do not); items
 * that hold an agent waiting before those that do not; then the longest wait first.
 * Keyboard: ↑ ↓ move the active item; ⌘↩ runs the active card's primary action; ⌘⌫ denies the active approval.
 * `?state=ready|answered|empty|offline`. */
import { useEffect, useState, type ReactNode } from "react";
import { Button, Tooltip } from "@heroui/react";
import ny from "../../../../screens/needs-you/content.json";
import board from "../../../../screens/lanes-board/content.json";
import { ApprovalCard, type ApprovalRequest } from "../App";
import type { ApprovalState } from "../../../shared/fixture";
import { StatusIndicator, labelOf, reasonOf, type AnyStatusKey } from "../status";
import { Icon } from "../icons";
import { CoreBanner, Frame, Poem, minutesAgo, mount, pickState } from "./common";
import { QuestionCard, type Question, type QuestionState } from "./QuestionCard";

const STATES = ["ready", "answered", "empty", "offline"] as const;
type State = (typeof STATES)[number];
const state = pickState<State>(STATES, "ready");
type Row = (typeof ny.rows)[number] & { reason?: string; note?: string };

/** The active item: an ink bar beside it (selected = tile/bar, never colour alone; states.md §2). */
function Item({ active, onFocus, children, label }: { active: boolean; onFocus: () => void; children: ReactNode; label: string }) {
  return (
    <li className="relative" aria-current={active || undefined} aria-label={label} onFocusCapture={onFocus} onPointerDown={onFocus}>
      {active && <span className="absolute top-2 bottom-2 -left-3 w-[3px] rounded-full bg-foreground" aria-hidden="true" />}
      {children}
    </li>
  );
}

function AttentionRow({ r, inactive }: { r: Row; inactive: boolean }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-surface px-4 py-3 shadow-surface">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-ui font-medium">{r.id}</span>
        <span className="flex min-w-0 items-center gap-2 text-caption text-muted">
          <StatusIndicator status={r.state as AnyStatusKey} placement="row" since={minutesAgo(r.sinceMin)} reason={r.reason as never} />
          {r.note && <span className="min-w-0 truncate">· {r.note}</span>}
        </span>
      </div>
      {inactive ? (
        <Tooltip delay={200}>
          <Button size="sm" variant="tertiary" aria-disabled="true" className="opacity-50" aria-label={`${r.action}，${board.offline.inactive}`}>
            {r.action}
          </Button>
          <Tooltip.Content>{board.offline.inactive}</Tooltip.Content>
        </Tooltip>
      ) : (
        <Button size="sm" variant="tertiary" onPress={() => (location.href = r.href)}>
          {r.action}
        </Button>
      )}
    </div>
  );
}

function Needs() {
  const offline = state === "offline";
  const [approval, setApproval] = useState<ApprovalState>("pending");
  const [question, setQuestion] = useState<QuestionState>(state === "answered" ? "answered" : "pending");
  const [active, setActive] = useState(0);
  const rows = ny.rows as Row[];
  const approvalPending = approval === "pending" || approval === "pending-expanded";
  // Items in order; resolved cards stay as receipts in place and the keyboard skips them.
  const items = [
    { id: "approval", open: approvalPending },
    { id: "question", open: question === "pending" },
    ...rows.map((r) => ({ id: r.id, open: true })),
  ];
  const firstOpen = items.findIndex((i) => i.open);
  const current = items[active]?.open ? active : firstOpen;

  useEffect(() => {
    if (offline || state === "empty") return;
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (!typing && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        for (let i = current + step; i >= 0 && i < items.length; i += step)
          if (items[i].open) {
            setActive(i);
            break;
          }
      } else if (e.metaKey && e.key === "Enter" && items[current]?.id === "approval") {
        e.preventDefault();
        setApproval("approved");
      } else if (e.metaKey && e.key === "Backspace" && !typing && items[current]?.id === "approval") {
        e.preventDefault();
        setApproval("denied");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const openCount = items.filter((i) => i.open).length;
  const title = board.groups.needs;
  const q = ny.question.q as Question;

  return (
    <Frame
      nav="needs"
      title={title}
      offline={offline}
      trailing={state !== "empty" && <span className="text-caption text-muted tabular-nums">{openCount} 项</span>}
      banner={offline && <CoreBanner asOf={ny.asOf} action={ny.offline.action} />}
    >
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-4 px-6 py-6">
        {state === "empty" ? (
          <Poem text={ny.emptyLine.text} source={ny.emptyLine.source} />
        ) : (
          <>
            <p className="m-0 flex items-center gap-2 px-1 text-caption text-muted">
              <Icon name="keyboard" size={14} />
              {offline ? ny.offline.inactive : ny.keys}
            </p>
            <ol className="m-0 flex list-none flex-col gap-3 p-0" aria-label={title}>
              <Item active={!offline && current === 0} onFocus={() => setActive(0)} label={`${ny.approval.lane}，${labelOf("approval.pending")}`}>
                <div inert={offline || undefined} data-disabled={offline || undefined} className={offline ? "opacity-60" : undefined}>
                  <ApprovalCard state={approval} setState={setApproval} request={ny.approval.request as ApprovalRequest} />
                </div>
              </Item>
              <Item active={!offline && current === 1} onFocus={() => setActive(1)} label={`${ny.question.lane}，${labelOf("question.pending")}，${reasonOf("task.blocked.owner_input")}`}>
                <div inert={offline || undefined} data-disabled={offline || undefined} className={offline ? "opacity-60" : undefined}>
                  <QuestionCard q={q} state={question} onAnswer={() => setQuestion("answered")} active={current === 1} accent={!approvalPending} />
                </div>
              </Item>
              {rows.map((r, i) => (
                <Item key={r.id} active={!offline && current === i + 2} onFocus={() => setActive(i + 2)} label={`${r.id}，${labelOf(r.state as AnyStatusKey)}`}>
                  <AttentionRow r={r} inactive={offline} />
                </Item>
              ))}
            </ol>
          </>
        )}
      </div>
    </Frame>
  );
}

mount(Needs);
