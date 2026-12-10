/* D1 shared parts: page bootstrap, the window frame (sidebar + title bar), the core banner, the module poem,
 * sections, key/value rows and diff counts. States are drawn only by StatusIndicator / RiskChip / CountBadge
 * (states.md §8); copy lives in design/screens/<screen>/content.json (voice.md). */
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Avatar, Button, Header, Label, ListBox, ScrollShadow, Tooltip } from "@heroui/react";
import "../radius";
import "../index.css";
import "./d1.css";
import { rail } from "../../../shared/fixture";
import { DevControls, showControls, useTheme } from "../theme";
import { CountBadge, StatusIndicator, aggregate, counter, labelOf, type AnyStatusKey } from "../status";
import { Icon, type IconName } from "../icons";
import board from "../../../../screens/lanes-board/content.json";

const params = new URLSearchParams(location.search);
/** `?state=` restricted to the screen's list (unknown values fall back). */
export function pickState<T extends string>(allowed: readonly T[], fallback: T): T {
  const v = params.get("state") as T | null;
  return v && allowed.includes(v) ? v : fallback;
}

/** Epoch ms for "entered this state n minutes ago" (+5 s so the minute count is stable in captures). */
export const minutesAgo = (n: number) => Date.now() - n * 60_000 - 5_000;
export const secondsAgo = (n: number) => Date.now() - n * 1_000;

/** Mount a D1 page with the product theme; `data-ready` tells the screenshot harness to capture. */
export function mount(Page: () => ReactNode) {
  function Root() {
    const theme = useTheme();
    useEffect(() => {
      requestAnimationFrame(() => requestAnimationFrame(() => (document.documentElement.dataset.ready = "")));
    }, []);
    return (
      <>
        <Page />
        {showControls && <DevControls {...theme} />}
      </>
    );
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  );
}

/* ───────────────────────── Sidebar ───────────────────────── */

type Lane = (typeof board.lanes)[number];
export const laneKey = (l: Lane) => l.state as AnyStatusKey;
/** Needs-you: an open attention item (overview §2.11) — the owner's move, an unknown outcome, or a question only the owner can answer. */
export function needsYou(l: { state: string; reason?: string }): boolean {
  const k = l.state as AnyStatusKey;
  return ["task.waiting_approval", "task.awaiting_review", "task.awaiting_merge", "task.outcome_unknown"].includes(k) || (k === "task.blocked" && l.reason === "task.blocked.owner_input");
}

/** Order of needs-you items (lanes board group and needs-you section): approvals first (they expire), then questions
 * (they hold an agent waiting), then review and merge (the agent is done), then unknown outcomes; ties: longest wait first. */
export function needsRank(l: { state: string; reason?: string }): number {
  const order = ["task.waiting_approval", "task.blocked", "task.awaiting_review", "task.awaiting_merge", "task.outcome_unknown"];
  return order.indexOf(l.state);
}

export type Nav = "needs" | "tasks" | "settings";

function NavItem({ id, icon, label, aria, count = 0, children }: { id: string; icon: IconName; label: string; aria?: string; count?: number; children?: ReactNode }) {
  return (
    <ListBox.Item id={id} textValue={label} aria-label={aria ?? label} className="data-[selected=true]:bg-default">
      {/* Needs-you count: an ink count badge (states.md §3 Badge); the registry has no needs-you counter yet, the number uses `tasks`. */}
      <CountBadge counter="tasks" n={count}>
        <span className="flex size-8 flex-none items-center justify-center rounded-full text-foreground">
          <Icon name={icon} />
        </span>
      </CountBadge>
      <Label className="flex-1 truncate">{label}</Label>
      {children}
    </ListBox.Item>
  );
}

function Sidebar({ nav, offline }: { nav: Nav; offline?: boolean }) {
  const needs = offline ? [] : board.lanes.filter(needsYou);
  const top = aggregate(board.lanes.filter((l) => !["task.done", "task.failed", "task.cancelled"].includes(l.state)).map(laneKey));
  const go = (k: string) => {
    if (k === "needs" && nav !== "needs") location.href = "needs.html";
    if (k === "tasks" && nav !== "tasks") location.href = "lanes.html";
    if (k === "settings" && nav !== "settings") location.href = "settings.html";
  };
  const needsAria = [board.groups.needs, needs.length ? `${needs.length} 项` : ""].filter(Boolean).join("，");
  const tasksAria = ["任务", top ? labelOf(top) : ""].filter(Boolean).join("，");
  return (
    <aside className="flex w-[248px] flex-none flex-col border-r border-separator bg-background-secondary">
      <div className="flex h-[52px] flex-none items-center px-4" aria-hidden="true">
        <span className="inline-flex gap-2">
          <i className="size-3 rounded-full bg-[#ff5f57]" />
          <i className="size-3 rounded-full bg-[#febc2e]" />
          <i className="size-3 rounded-full bg-[#28c840]" />
        </span>
      </div>
      <nav aria-label="主导航" className="px-2 pb-2">
        <ListBox aria-label="主导航" selectionMode="single" selectedKeys={nav === "settings" ? [] : [nav]} onAction={(k) => go(String(k))}>
          <NavItem id="needs" icon="inbox" label={board.groups.needs} aria={needsAria} count={needs.length} />
          <NavItem id="tasks" icon="list-todo" label="任务" aria={tasksAria}>
            {top && !offline && <StatusIndicator status={top} placement="icon" />}
          </NavItem>
        </ListBox>
      </nav>
      <ScrollShadow className="flex-1 px-2" hideScrollBar>
        <ListBox aria-label="对话" selectionMode="single" selectedKeys={[]} onAction={() => (location.href = "index.html?state=idle&approval=approved")}>
          <ListBox.Section>
            <Header>Bot</Header>
            {rail.bots.map((b) => (
              <ListBox.Item key={b.id} id={b.id} textValue={b.name} aria-label={[b.name, b.working ? labelOf("bot.working") : "", b.unread ? counter("unread", b.unread) : ""].filter(Boolean).join("，")}>
                <CountBadge counter="unread" n={b.unread ?? 0}>
                  <Avatar size="sm">
                    <Avatar.Fallback>{b.mono}</Avatar.Fallback>
                  </Avatar>
                </CountBadge>
                <Label className="flex-1 truncate">{b.name}</Label>
                {b.working && <StatusIndicator status="bot.working" placement="icon" />}
              </ListBox.Item>
            ))}
          </ListBox.Section>
          <ListBox.Section>
            <Header>群组</Header>
            {rail.groups.map((g) => (
              <ListBox.Item key={g.id} id={g.id} textValue={g.name} aria-label={[g.name, labelOf("bot.working"), counter("unread", g.unread)].join("，")}>
                <CountBadge counter="unread" n={g.unread}>
                  <Avatar size="sm">
                    <Avatar.Fallback>{g.mono}</Avatar.Fallback>
                  </Avatar>
                </CountBadge>
                <Label className="flex-1 truncate">{g.name}</Label>
                <StatusIndicator status="bot.working" placement="icon" />
              </ListBox.Item>
            ))}
          </ListBox.Section>
        </ListBox>
      </ScrollShadow>
      <div className="flex items-center gap-2 px-2 py-2">
        <ListBox aria-label="设置" selectionMode="single" selectedKeys={nav === "settings" ? ["settings"] : []} onAction={(k) => go(String(k))} className="flex-1">
          <NavItem id="settings" icon="settings" label="设置" />
        </ListBox>
      </div>
    </aside>
  );
}

/* ───────────────────────── Frame ───────────────────────── */

export function Frame({
  nav,
  title,
  back,
  trailing,
  banner,
  footer,
  offline,
  children,
}: {
  nav: Nav;
  title: ReactNode;
  back?: { label: string; href: string };
  trailing?: ReactNode;
  banner?: ReactNode;
  footer?: ReactNode;
  offline?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full overflow-hidden bg-background text-foreground">
      <Sidebar nav={nav} offline={offline} />
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-[52px] flex-none items-center justify-between gap-4 border-b border-separator px-5">
          <div className="flex min-w-0 items-center gap-2">
            {back && (
              <Tooltip delay={300}>
                <Button isIconOnly size="sm" variant="ghost" aria-label={`返回${back.label}`} onPress={() => (location.href = back.href)}>
                  <Icon name="arrow-left" />
                </Button>
                <Tooltip.Content>返回{back.label}</Tooltip.Content>
              </Tooltip>
            )}
            <h1 className="min-w-0 truncate text-ui font-medium">{title}</h1>
          </div>
          <div className="flex flex-none items-center gap-2 text-ui">{trailing}</div>
        </header>
        {banner}
        <div className="d1-scroll min-h-0 flex-1 overflow-y-auto" data-scroll>
          {children}
        </div>
        {footer}
      </main>
    </div>
  );
}

/* ───────────────────────── Parts ───────────────────────── */

/** Core disconnected (states.md §3 banner; `core.disconnected` has B in `where`). Content below is stale. */
export function CoreBanner({ asOf, action }: { asOf: string; action: string }) {
  return (
    <div role="status" className="flex flex-none items-center gap-3 border-b border-separator bg-surface-secondary px-5 py-2 text-ui">
      <StatusIndicator status="core.disconnected" placement="row" />
      <span className="text-caption text-muted tabular-nums">更新于 {asOf}</span>
      <Button size="sm" variant="tertiary" className="ml-auto">
        {action}
      </Button>
    </div>
  );
}

/** Module empty state: one classical line (voice.md §2), hint level, at most one primary action. */
export function Poem({ text, source, action }: { text: string; source: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-5 px-6 py-[12vh]">
      <figure className="empty-line m-0 flex flex-col items-center gap-2 text-center">
        <blockquote className="empty-line__text m-0 text-muted">{text}</blockquote>
        <figcaption className="text-caption text-muted">{source}</figcaption>
      </figure>
      {action}
    </div>
  );
}

/** A titled group: caption heading (+ optional note / trailing) above a surface card. */
export function Section({ title, note, trailing, children, plain }: { title: string; note?: ReactNode; trailing?: ReactNode; children: ReactNode; plain?: boolean }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <div className="flex min-h-6 items-baseline gap-2 px-1">
        <h2 className="text-caption font-medium text-muted">{title}</h2>
        {note && <span className="min-w-0 truncate text-caption text-muted">{note}</span>}
        {trailing && <span className="ml-auto flex items-center gap-2">{trailing}</span>}
      </div>
      {plain ? children : <div className="d1-card overflow-hidden rounded-xl bg-surface shadow-surface">{children}</div>}
    </section>
  );
}

/** Key/value rows: muted key column, value column (voice.md §1: layout, not punctuation). */
export function KV({ rows, mono = [] }: { rows: [string, ReactNode][]; mono?: string[] }) {
  return (
    <dl className="grid grid-cols-[112px_1fr] gap-x-4 gap-y-1.5 text-ui">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className={`m-0 min-w-0 break-words ${mono.includes(k) ? "font-mono text-code" : ""}`}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** +added −removed, code colours (diff), tabular. */
export function DiffStat({ add, del }: { add: number; del: number }) {
  return (
    <span className="font-mono text-caption tabular-nums" aria-label={`新增 ${add} 行，删除 ${del} 行`}>
      <span className="text-code-inserted">+{add}</span> <span className="text-code-deleted">−{del}</span>
    </span>
  );
}

/** Middle truncation for paths (states.md §5): keep the file name; full value in title + aria-label. */
export function Path({ value, className = "" }: { value: string; className?: string }) {
  const cut = value.lastIndexOf("/");
  const head = cut > 0 ? value.slice(0, cut + 1) : "";
  const tail = cut > 0 ? value.slice(cut + 1) : value;
  return (
    <span className={`d1-path font-mono text-code ${className}`} title={value} aria-label={value}>
      <span className="d1-path__head">{head}</span>
      <span className="d1-path__tail">{tail}</span>
    </span>
  );
}

/** Rows divided by hairlines inside a Section card. */
export function Rows({ children }: { children: ReactNode }) {
  return <ul className="d1-rows m-0 list-none p-0">{children}</ul>;
}

export function useToggle(initial: boolean): [boolean, () => void, (v: boolean) => void] {
  const [v, setV] = useState(initial);
  return [v, () => setV((x) => !x), setV];
}
