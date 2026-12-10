/* D1 · Review / acceptance (design/screens/review/spec.md). One change's evidence: the tasks.md checklist with a
 * result per task, the default checks, integrity checks, automatic fix rounds (≤ 2), the diff; then 验收 / 退回修改,
 * the finalize steps (收尾中), the PR waiting for the owner's merge (待合并) and CI failing after acceptance.
 * `?state=verifying|review|send-back|discard|finalizing|awaiting-merge|ci-failed|failed|stale`. */
import { useState, type ReactNode } from "react";
import { AlertDialog, Button, Checkbox, TextArea, Tooltip } from "@heroui/react";
import rv from "../../../../screens/review/content.json";
import board from "../../../../screens/lanes-board/content.json";
import { StatusIndicator, type AnyStatusKey, type StatusKey } from "../status";
import { Icon } from "../icons";
import { CoreBanner, DiffStat, Frame, Path, Rows, Section, minutesAgo, mount, pickState, secondsAgo } from "./common";

const STATES = ["verifying", "review", "send-back", "discard", "finalizing", "awaiting-merge", "ci-failed", "failed", "stale"] as const;
type State = (typeof STATES)[number];
const state = pickState<State>(STATES, "review");
const L = rv.labels;

type Task = { id: string; title: string; command?: string; result?: string; took?: string; output?: string[]; owner?: string; confirmed?: boolean };
type StepKey = Extract<StatusKey, `step.${string}`>;

/** Derived task state shown in the title bar for each screen state (one derived state, states.md §1). */
const TASK_STATE: Record<State, { key: AnyStatusKey; reason?: string; sinceMin?: number }> = {
  verifying: { key: "task.verifying", sinceMin: 2 },
  review: { key: "task.awaiting_review", sinceMin: 9 },
  "send-back": { key: "task.awaiting_review", sinceMin: 9 },
  discard: { key: "task.awaiting_review", sinceMin: 9 },
  stale: { key: "task.awaiting_review", sinceMin: 9 },
  finalizing: { key: "task.finalizing", sinceMin: 1 },
  "awaiting-merge": { key: "task.awaiting_merge", sinceMin: 3 },
  "ci-failed": { key: "task.awaiting_merge", reason: "task.awaiting_merge.ci_failed", sinceMin: 16 },
  failed: { key: "task.failed", reason: "task.failed.tests" },
};
const accepted = state === "finalizing" || state === "awaiting-merge" || state === "ci-failed";

function tasksFor(s: State): Task[] {
  const base = rv.tasks as Task[];
  if (s === "verifying") return base.map((t, i) => (t.command ? { ...t, result: i < 3 ? t.result : i === 4 ? "step.running" : undefined, output: undefined } : t));
  if (s === "failed") {
    const f = rv.failed.tasks as Record<string, Partial<Task>>;
    return base.map((t) => ({ ...t, ...(f[t.id] ?? {}) }));
  }
  if (accepted) return base.map((t) => (t.owner ? { ...t, confirmed: true } : t));
  return base;
}

/* ── Results ─────────────────────────────────────────────────── */

/** One verification result: registry step state (+ failed → fixed), duration; nothing when not run yet. */
function StepResult({ result, took, sinceSec }: { result?: string; took?: string; sinceSec?: number }) {
  if (!result)
    return <span className="text-caption text-muted">{L.notRun}</span>;
  return (
    <span className="flex flex-none items-center gap-1.5 text-caption tabular-nums text-muted">
      {result === "step.fixed" ? (
        <>
          <StatusIndicator status="step.failed" placement="label" />
          <span aria-hidden="true">→</span>
          <StatusIndicator status="step.fixed" placement="label" />
        </>
      ) : (
        <StatusIndicator status={result as StepKey} placement="label" since={sinceSec !== undefined ? secondsAgo(sinceSec) : result === "step.running" ? minutesAgo(1) : undefined} />
      )}
      {took && <span>{took}</span>}
    </span>
  );
}

function Output({ lines }: { lines: string[] }) {
  return (
    <pre className="m-0 overflow-x-auto rounded-lg bg-surface-secondary px-3 py-2 font-mono text-code">
      {lines.map((l, i) => (
        <div key={i}>{l}</div>
      ))}
    </pre>
  );
}

/** A neutral flag on a checklist item (G-12: a flag inside awaiting_review, not a state). */
function Flag({ children }: { children: ReactNode }) {
  return <span className="inline-flex flex-none items-center rounded-md bg-default px-1.5 text-caption font-medium text-foreground">{children}</span>;
}

function TaskRow({ t, confirmed, onConfirm, locked, open: initiallyOpen }: { t: Task; confirmed: boolean; onConfirm: (v: boolean) => void; locked: boolean; open?: boolean }) {
  const [open, setOpen] = useState(!!initiallyOpen);
  return (
    <li className="flex flex-col gap-2 px-4 py-3" data-task={t.id}>
      <div className="flex items-start gap-3">
        <span className="w-7 flex-none pt-px font-mono text-caption text-muted tabular-nums">{t.id}</span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-ui">{t.title}</span>
          {t.command && <code className="min-w-0 truncate font-mono text-caption text-muted" title={t.command}>{t.command}</code>}
          {t.owner && (
            <span className="flex min-w-0 items-center gap-2 text-caption text-muted">
              <Flag>{t.owner === "review" ? L.reviewTag : L.manualTag}</Flag>
              {t.owner === "review" && <span className="min-w-0 truncate">{L.reviewWhy}</span>}
            </span>
          )}
        </div>
        <div className="flex flex-none items-center gap-2 pt-px">
          {t.command && <StepResult result={t.result} took={t.took} />}
          {t.command && t.output && (
            <Button isIconOnly size="sm" variant="ghost" aria-label={open ? "收起输出" : "展开输出"} aria-expanded={open} onPress={() => setOpen((v) => !v)}>
              <Icon name={open ? "chevron-up" : "chevron-down"} />
            </Button>
          )}
          {t.owner && (
            <Checkbox isSelected={confirmed} onChange={onConfirm} isDisabled={locked} aria-label={`${t.id} ${t.title}，${L.confirm}`}>
              <Checkbox.Content>
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <span className="text-ui">{L.confirm}</span>
              </Checkbox.Content>
            </Checkbox>
          )}
        </div>
      </div>
      {open && t.output && (
        <div className="pl-10">
          <Output lines={t.output} />
        </div>
      )}
    </li>
  );
}

/* ── Sections ────────────────────────────────────────────────── */

function Checklist({ tasks, confirmed, setConfirmed, locked, openFailed }: { tasks: Task[]; confirmed: Record<string, boolean>; setConfirmed: (id: string, v: boolean) => void; locked: boolean; openFailed?: boolean }) {
  const cmd = tasks.filter((t) => t.command).length;
  const own = tasks.filter((t) => t.owner).length;
  return (
    <Section title={L.checklist} note={`${L.checklistNote} · ${tasks.length} 项：${cmd} 项有验证命令，${own} 项要你确认`}>
      <Rows>
        {tasks.map((t) => (
          <TaskRow key={t.id} t={t} confirmed={!!confirmed[t.id]} onConfirm={(v) => setConfirmed(t.id, v)} locked={locked} open={openFailed && t.result === "step.failed"} />
        ))}
      </Rows>
    </Section>
  );
}

function Defaults({ run }: { run: boolean }) {
  return (
    <Section title={L.defaults} note={L.defaultsNote}>
      <Rows>
        {rv.defaults.map((d) => (
          <li key={d.command} className="flex items-center gap-3 px-4 py-2.5">
            <code className="min-w-0 flex-1 truncate font-mono text-code">{d.command}</code>
            <span className="flex-none text-caption text-muted">{d.source}</span>
            <StepResult result={run ? d.result : undefined} took={run ? d.took : undefined} />
          </li>
        ))}
      </Rows>
    </Section>
  );
}

function Integrity() {
  return (
    <Section title={L.tamper}>
      <ul className="m-0 grid list-none grid-cols-2 gap-x-6 gap-y-2 px-4 py-3">
        {rv.tamper.map((t) => (
          <li key={t} className="flex items-center gap-2 text-ui">
            <StatusIndicator status="step.done" placement="icon" />
            {t}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function FixRounds({ data }: { data: { used: number; max: number; history: { round: string; at: string; text: string }[] } }) {
  return (
    <Section title={L.fixes} note={`已用 ${data.used}/${data.max} 轮`}>
      <Rows>
        {data.history.map((h) => (
          <li key={h.round} className="flex items-baseline gap-3 px-4 py-2.5 text-ui">
            <span className="w-12 flex-none text-muted">{h.round}</span>
            <time className="w-11 flex-none text-caption text-muted tabular-nums">{h.at}</time>
            <span className="min-w-0">{h.text}</span>
          </li>
        ))}
      </Rows>
    </Section>
  );
}

function Diff() {
  const files = rv.files as [string, number, number][];
  const add = files.reduce((a, f) => a + f[1], 0);
  const del = files.reduce((a, f) => a + f[2], 0);
  return (
    <Section
      title={L.diff}
      note={
        <>
          {files.length} 个文件 · <DiffStat add={add} del={del} />
        </>
      }
    >
      <Rows>
        {files.map(([p, a, d]) => (
          <li key={p} className="flex items-center gap-3 px-4 py-2">
            <Path value={p} className="min-w-0 flex-1" />
            <DiffStat add={a} del={d} />
          </li>
        ))}
      </Rows>
    </Section>
  );
}

function Finalize() {
  return (
    <Section title={L.finalize} note={L.finalizeNote}>
      <Rows>
        {rv.finalizeSteps.map((s, i) => (
          <li key={s.title} className="flex items-center gap-3 px-4 py-2.5">
            <span className="w-5 flex-none font-mono text-caption text-muted">{i + 1}</span>
            <span className="min-w-0 flex-1 text-ui">{s.title}</span>
            <StepResult result={s.result} took={s.took} sinceSec={s.sinceSec} />
          </li>
        ))}
      </Rows>
    </Section>
  );
}

function PullRequest({ failed }: { failed: boolean }) {
  const checks = failed ? rv.ciFailed : rv.ciChecks;
  return (
    <Section title={L.pr} note={`${rv.prInfo.number} · ${rv.prInfo.opened} 创建`}>
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex items-center gap-2">
          <Icon name="git-pull-request" />
          <span className="text-ui font-medium">
            {rv.prInfo.number} {rv.prInfo.title}
          </span>
          <span className="min-w-0 truncate font-mono text-caption text-muted">{rv.prInfo.url}</span>
        </div>
        <p className="m-0 text-ui text-muted">{failed ? L.ciNote : L.mergeNote}</p>
      </div>
      <Rows>
        {checks.map((c) => (
          <li key={c.name} className="flex items-center gap-3 px-4 py-2.5">
            <span className="w-8 flex-none text-caption text-muted">{L.ci}</span>
            <code className="min-w-0 flex-1 truncate font-mono text-code">{c.name}</code>
            <StepResult result={c.result} took={c.took} />
          </li>
        ))}
        {failed && (
          <li className="px-4 py-3">
            <Output lines={rv.ciLog} />
          </li>
        )}
      </Rows>
    </Section>
  );
}

/* ── Action bar ──────────────────────────────────────────────── */

/** Inactive but focusable (states.md §2): stays in the tab order, explains itself in a tooltip and the bar. */
function InactiveButton({ label, reason, primary }: { label: string; reason: string; primary?: boolean }) {
  return (
    <Tooltip delay={200}>
      <Button variant={primary ? "primary" : "tertiary"} aria-disabled="true" aria-label={`${label}，${reason}`} className="opacity-50">
        {label}
      </Button>
      <Tooltip.Content>{reason}</Tooltip.Content>
    </Tooltip>
  );
}

function Bar({ left, children }: { left?: ReactNode; children: ReactNode }) {
  return (
    <footer className="flex flex-none flex-col gap-3 border-t border-separator bg-background px-5 py-3">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 text-ui text-muted">{left}</div>
        {children}
      </div>
    </footer>
  );
}

function DiscardDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <AlertDialog.Backdrop isOpen={open} onOpenChange={onOpenChange}>
      <AlertDialog.Container>
        <AlertDialog.Dialog className="sm:max-w-[420px]">
          <AlertDialog.Header>
            <AlertDialog.Heading>{L.discardTitle}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <p className="m-0 text-ui">{L.discardBody}</p>
          </AlertDialog.Body>
          <AlertDialog.Footer>
            {/* Cancel is default and leading; the verb button names the action (states.md §3). */}
            <Button slot="close" variant="tertiary" autoFocus>
              {L.cancel}
            </Button>
            <Button slot="close" variant="danger">
              {L.discard}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

/* ── Page ────────────────────────────────────────────────────── */

function Review() {
  const tasks = tasksFor(state);
  const [confirmed, setConfirmedMap] = useState<Record<string, boolean>>(() => Object.fromEntries(tasks.filter((t) => t.owner).map((t) => [t.id, !!t.confirmed])));
  const [sendBack, setSendBack] = useState(state === "send-back");
  const [discard, setDiscard] = useState(state === "discard");
  const setConfirmed = (id: string, v: boolean) => setConfirmedMap((m) => ({ ...m, [id]: v }));
  const open = Object.values(confirmed).filter((v) => !v).length;
  const ts = TASK_STATE[state];
  const stale = state === "stale";
  const reviewing = ["review", "send-back", "discard", "stale"].includes(state);

  const trailing = (
    <>
      <StatusIndicator status={ts.key} placement="label" since={ts.sinceMin !== undefined ? minutesAgo(ts.sinceMin) : undefined} reason={ts.reason as never} />
      <Button size="sm" variant="tertiary">
        <Icon name="terminal" />
        {L.openLane}
      </Button>
    </>
  );

  let footer: ReactNode = null;
  if (reviewing) {
    const blocked = stale ? L.acceptStale : open > 0 ? L.acceptBlocked.replace("{n}", String(open)) : "";
    footer = sendBack ? (
      <footer className="flex flex-none flex-col gap-2 border-t border-separator bg-background px-5 py-3">
        <label htmlFor="sendback-note" className="text-caption text-muted">
          {L.noteLabel}
        </label>
        <TextArea id="sendback-note" rows={2} defaultValue={rv.draftNote} placeholder={L.notePlaceholder} className="w-full" />
        <div className="flex items-center gap-2">
          <p className="m-0 min-w-0 flex-1 text-caption text-muted">{L.sendBackHint}</p>
          <Button variant="tertiary" onPress={() => setSendBack(false)}>
            {L.noteCancel}
          </Button>
          <Button variant="primary">{L.noteSend}</Button>
        </div>
      </footer>
    ) : (
      <Bar left={blocked || `自动修复已用 ${rv.fixRounds.used}/${rv.fixRounds.max} 轮`}>
        <Button variant="ghost" onPress={() => setDiscard(true)} isDisabled={stale}>
          {L.discard}
        </Button>
        {stale ? (
          <InactiveButton label={L.sendBack} reason={L.acceptStale} />
        ) : (
          <Button variant="tertiary" onPress={() => setSendBack(true)}>
            <Icon name="undo-2" />
            {L.sendBack}
          </Button>
        )}
        {blocked ? (
          <InactiveButton label={L.accept} reason={blocked} primary />
        ) : (
          <Button variant="primary" onPress={() => (location.search = "?state=finalizing")}>
            {L.accept}
          </Button>
        )}
      </Bar>
    );
  } else if (state === "awaiting-merge") {
    footer = (
      <Bar left={L.mergeNote.split("；")[0]}>
        <Button variant="primary">
          <Icon name="external-link" />
          {L.merge}
        </Button>
      </Bar>
    );
  } else if (state === "ci-failed") {
    footer = (
      <Bar left={L.ciBar}>
        <Button variant="tertiary">
          <Icon name="external-link" />
          {L.ciView}
        </Button>
        <Button variant="primary">
          <Icon name="undo-2" />
          {L.ciSendBack}
        </Button>
      </Bar>
    );
  } else if (state === "failed") {
    footer = (
      <Bar left={L.retryNote}>
        <Button variant="ghost" onPress={() => setDiscard(true)}>
          {L.discard}
        </Button>
        <Button variant="primary">
          <Icon name="rotate-ccw" />
          {L.retry}
        </Button>
      </Bar>
    );
  }

  return (
    <Frame
      nav="tasks"
      back={{ label: L.back, href: "lanes.html" }}
      title={rv.change}
      trailing={trailing}
      offline={stale}
      banner={stale && <CoreBanner asOf={rv.asOf} action={board.offline.action} />}
      footer={footer}
    >
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6 px-6 py-6">
        <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-caption text-muted">
          <span>{rv.repo}</span>
          <span>{rv.agent}</span>
          <span className="inline-flex items-center gap-1">
            <Icon name="git-branch" size={14} />
            <span className="font-mono">{rv.branch}</span>
          </span>
          <span>{rv.attempt}</span>
          <span className="font-mono">
            候选 {rv.candidate} · 目标 {rv.target}
          </span>
          {state !== "verifying" && (
            <span className="tabular-nums">
              {rv.verifiedAt} 验证，用时 {rv.verifyTook}
            </span>
          )}
        </p>
        {state === "finalizing" && <Finalize />}
        {(state === "awaiting-merge" || state === "ci-failed") && <PullRequest failed={state === "ci-failed"} />}
        <Checklist tasks={tasks} confirmed={confirmed} setConfirmed={setConfirmed} locked={accepted || state === "verifying"} openFailed={state === "failed"} />
        <Defaults run={state !== "verifying"} />
        {state !== "verifying" && <Integrity />}
        <FixRounds data={state === "failed" ? rv.failed.fixRounds : rv.fixRounds} />
        <Diff />
      </div>
      <DiscardDialog open={discard} onOpenChange={setDiscard} />
    </Frame>
  );
}

mount(Review);
