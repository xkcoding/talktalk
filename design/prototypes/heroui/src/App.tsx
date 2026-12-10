import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Accordion,
  Avatar,
  Badge,
  Button,
  Card,
  Chip,
  Disclosure,
  Dropdown,
  Header,
  Input,
  Kbd,
  Label,
  ListBox,
  ScrollShadow,
  Separator,
  Spinner,
  Table,
  TextArea,
  Tooltip,
  Typography,
} from "@heroui/react";
import {
  ArrowRotateLeft,
  ArrowShapeTurnUpLeft,
  ArrowUp,
  ChevronDown,
  CircleCheck,
  CircleCheckFill,
  CircleXmarkFill,
  Copy,
  FaceRobot,
  FileText,
  Files,
  Globe,
  ListCheck,
  Paperclip,
  PencilToSquare,
  Plus,
  Shield,
  StopFill,
  Terminal,
  Xmark,
} from "@gravity-ui/icons";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Element, ElementContent } from "hast";
import { highlight, highlighter } from "./highlight";
import {
  C,
  approval,
  codeFile,
  initialApproval,
  initialState,
  lanes,
  markdownBody,
  markdownTail,
  rail,
  steps,
  traceSummary,
  type ApprovalState,
  type StepView,
  type ViewState,
} from "../../shared/fixture";
import { DevControls, showControls, useTheme } from "./theme";

const stepIcon: Record<string, ReactNode> = {
  files: <Files />,
  globe: <Globe />,
  terminal: <Terminal />,
  "file-pen-line": <PencilToSquare />,
  "list-checks": <ListCheck />,
  bot: <FaceRobot />,
};

export function App() {
  const [view, setView] = useState<ViewState>(initialState);
  const [approvalState, setApprovalState] = useState<ApprovalState>(initialApproval);
  const [hlReady, setHlReady] = useState(false);
  const live = view === "streaming" || view === "trace-expanded";
  const empty = view === "empty";
  const theme = useTheme();

  useEffect(() => {
    highlighter.then(() => {
      setHlReady(true);
      document.documentElement.dataset.ready = ""; // screenshot harness waits for this
    });
  }, []);

  // Window-wide shortcuts (proposals from the approval-card spec).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const pending = approvalState === "pending" || approvalState === "pending-expanded";
      if (e.key === "Escape" && live) setView("idle");
      if (!pending) return;
      if (e.metaKey && e.key === "Enter") {
        e.preventDefault();
        setApprovalState("approved");
      } else if (e.metaKey && e.key === "Backspace" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        setApprovalState("denied");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [approvalState, live]);

  return (
    <div className="flex h-full overflow-hidden bg-background text-foreground">
      <Rail onNew={() => setView("empty")} />
      <main className="flex min-w-0 flex-1 flex-col">
        <TitleBar empty={empty} />
        {empty ? (
          <EmptyView />
        ) : (
          <Thread key={view} view={view} live={live} approvalState={approvalState} setApprovalState={setApprovalState} hlReady={hlReady} />
        )}
        <Dock view={view} live={live} empty={empty} approvalPending={approvalState === "pending" || approvalState === "pending-expanded"} onStop={() => setView("idle")} />
      </main>
      {showControls && <DevControls {...theme} />}
    </div>
  );
}

/* ───────────────────────── Rail ───────────────────────── */

function RailAvatar({ mono, unread }: { mono: string; unread?: number }) {
  const avatar = (
    <Avatar size="sm">
      <Avatar.Fallback>{mono}</Avatar.Fallback>
    </Avatar>
  );
  if (!unread) return avatar;
  return (
    <Badge.Anchor>
      {avatar}
      <Badge color="danger" size="sm" placement="top-right">
        {unread}
      </Badge>
    </Badge.Anchor>
  );
}

function RailItem({ id, name, mono, unread, working }: { id: string; name: string; mono: string; unread?: number; working?: boolean }) {
  const label = [name, working ? "工作中" : "", unread ? `${unread} 条未读` : ""].filter(Boolean).join("，");
  return (
    <ListBox.Item id={id} textValue={name} aria-label={label} className="data-[selected=true]:bg-default">
      <RailAvatar mono={mono} unread={unread} />
      <Label className="flex-1 truncate">{name}</Label>
      {working && <Spinner size="sm" color="current" aria-label="工作中" className="text-muted" />}
    </ListBox.Item>
  );
}

function Rail({ onNew }: { onNew: () => void }) {
  return (
    <aside className="flex w-[248px] flex-none flex-col border-r border-separator bg-background-secondary">
      <div className="flex h-[52px] flex-none items-center px-4" aria-hidden="true">
        <span className="inline-flex gap-2">
          <i className="size-3 rounded-full bg-[#ff5f57]" />
          <i className="size-3 rounded-full bg-[#febc2e]" />
          <i className="size-3 rounded-full bg-[#28c840]" />
        </span>
      </div>
      <div className="px-3 pb-2">
        <Button variant="tertiary" fullWidth onPress={onNew}>
          <Plus />
          新对话
        </Button>
      </div>
      <ScrollShadow className="flex-1 px-2" hideScrollBar>
        <ListBox aria-label="对话" selectionMode="single" defaultSelectedKeys={["architect"]} disallowEmptySelection>
          <ListBox.Section>
            <Header>Bot</Header>
            {rail.bots.map((b) => (
              <RailItem key={b.id} {...b} />
            ))}
          </ListBox.Section>
          <ListBox.Section>
            <Header>群组</Header>
            {rail.groups.map((g) => (
              <RailItem key={g.id} {...g} />
            ))}
          </ListBox.Section>
        </ListBox>
      </ScrollShadow>
      <div className="flex items-center gap-2 px-4 py-3">
        <Avatar size="sm">
          <Avatar.Fallback className="bg-bubble text-bubble-foreground">{rail.owner.mono}</Avatar.Fallback>
        </Avatar>
      </div>
    </aside>
  );
}

/* ───────────────────────── Title bar ───────────────────────── */

function TitleBar({ empty }: { empty: boolean }) {
  return (
    <header className="flex h-[52px] flex-none items-center justify-between border-b border-separator px-5">
      <div className="flex items-center gap-2.5">
        <Avatar size="sm">
          <Avatar.Fallback>{C.bot.mono}</Avatar.Fallback>
        </Avatar>
        <span className="text-ui font-medium">{C.bot.name}</span>
        <span className="text-ui text-muted">{empty ? "新对话" : `私聊 · ${C.bot.model}`}</span>
      </div>
      <Tooltip delay={200}>
        <Tooltip.Trigger aria-label={`${lanes.length} 个任务进行中`}>
          <Chip size="sm" variant="soft">
            <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
            <Chip.Label>{lanes.length} 个任务</Chip.Label>
          </Chip>
        </Tooltip.Trigger>
        <Tooltip.Content>
          <div className="flex flex-col gap-0.5 py-1 text-caption">
            {lanes.map((l) => (
              <span key={l.id}>
                {l.agent} › {l.id} · {l.status}
              </span>
            ))}
          </div>
        </Tooltip.Content>
      </Tooltip>
    </header>
  );
}

/* ───────────────────────── Trace ───────────────────────── */

function StepStatus({ s }: { s: StepView }) {
  if (s.status === "running")
    return (
      <span className="flex items-center gap-1.5 text-caption tabular-nums text-muted">
        <Spinner size="sm" color="current" />
        运行中 · {s.time}
      </span>
    );
  if (s.status === "fixed")
    return (
      <span className="flex items-center gap-1.5 text-caption tabular-nums text-muted">
        <span className="text-danger-soft-foreground">失败</span> → <span className="text-success-soft-foreground">已修复</span> · {s.time}
        <CircleCheck className="size-3.5 text-success-soft-foreground" aria-hidden="true" />
      </span>
    );
  return (
    <span className="flex items-center gap-1.5 text-caption tabular-nums text-muted">
      {s.time}
      <CircleCheck className="size-3.5 text-success-soft-foreground" aria-hidden="true" />
    </span>
  );
}

function StepDetail({ s }: { s: StepView }) {
  const d = s.detail;
  switch (d.kind) {
    case "paths":
      return (
        <ul className="space-y-0.5 font-mono text-caption text-muted">
          {d.items!.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      );
    case "sources":
      return (
        <div className="flex flex-wrap gap-1.5">
          {d.items!.map((h, i) => (
            <Chip key={h} size="sm" variant="secondary">
              <Chip.Label>
                {i + 1} · {h}
              </Chip.Label>
            </Chip>
          ))}
        </div>
      );
    case "output":
      return (
        <pre className="overflow-x-auto rounded-xl bg-surface-secondary p-3 font-mono text-code">
          {d.lines!.map(([k, l], i) => (
            <div key={i} className={k === "fail" ? "text-danger-soft-foreground" : k === "pass" ? "text-success-soft-foreground" : k === "dim" ? "text-muted" : ""}>
              {l}
            </div>
          ))}
        </pre>
      );
    case "diff":
      return (
        <ol className="overflow-x-auto rounded-xl bg-surface-secondary p-3 font-mono text-code" aria-label="改动">
          {d.lines!.map(([op, l], i) => (
            <li key={i} className={op === "+" ? "text-success-soft-foreground" : "text-danger-soft-foreground"}>
              <span className="sr-only">{op === "+" ? "新增" : "删除"}</span>
              {op} {l}
            </li>
          ))}
        </ol>
      );
    default:
      return <p className={d.mono ? "font-mono text-caption text-muted" : "text-ui text-muted"}>{d.text}</p>;
  }
}

function Trace({ live, initiallyOpen }: { live: boolean; initiallyOpen: boolean }) {
  const summary = traceSummary(live);
  return (
    <Disclosure defaultExpanded={initiallyOpen}>
      <Disclosure.Heading>
        <Disclosure.Trigger className="flex items-center gap-2 text-ui">
          {live ? <Spinner size="sm" color="current" /> : <CircleCheck className="size-4 text-success-soft-foreground" aria-hidden="true" />}
          <span>{summary.text}</span>
          <span className="tabular-nums text-muted">· {summary.count}</span>
          <Disclosure.Indicator />
        </Disclosure.Trigger>
      </Disclosure.Heading>
      <Disclosure.Content>
        <Disclosure.Body>
          <Accordion allowsMultipleExpanded defaultExpandedKeys={initiallyOpen ? ["t-test"] : []} className="mt-1">
            {steps(live).map((s) => (
              <Accordion.Item key={s.id} id={s.id}>
                <Accordion.Heading>
                  <Accordion.Trigger>
                    <span className="flex min-w-0 flex-1 items-center gap-2 text-ui">
                      <span className="text-muted [&>svg]:size-4" aria-hidden="true">
                        {stepIcon[s.icon]}
                      </span>
                      <span className="truncate">{s.title}</span>
                      {s.note && <span className="truncate text-muted">{s.note}</span>}
                      <span className="ml-auto pr-2">
                        <StepStatus s={s} />
                      </span>
                    </span>
                    <Accordion.Indicator />
                  </Accordion.Trigger>
                </Accordion.Heading>
                <Accordion.Panel>
                  <Accordion.Body>
                    <StepDetail s={s} />
                  </Accordion.Body>
                </Accordion.Panel>
              </Accordion.Item>
            ))}
          </Accordion>
        </Disclosure.Body>
      </Disclosure.Content>
    </Disclosure>
  );
}

/* ───────────────────────── Markdown ───────────────────────── */

export function CodeBlock({ code, lang, hlReady }: { code: string; lang: string; hlReady: boolean }) {
  const html = hlReady ? highlight(code, lang === "ts" ? "typescript" : lang) : null;
  return (
    <Card variant="secondary" className="codeblock gap-0 p-0">
      <div className="flex items-center justify-between px-3 pb-1 pt-2 text-caption text-muted">
        <span className="font-mono">
          {lang} · {codeFile}
        </span>
        <Tooltip delay={200}>
          <Button isIconOnly size="sm" variant="ghost" aria-label="复制代码">
            <Copy />
          </Button>
          <Tooltip.Content>复制</Tooltip.Content>
        </Tooltip>
      </div>
      {html ? (
        <div className="overflow-x-auto px-3 pb-3 font-mono text-code" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className="overflow-x-auto px-3 pb-3 font-mono text-code">{code}</pre>
      )}
    </Card>
  );
}

const textOf = (n: ElementContent): string => (n.type === "text" ? n.value : n.type === "element" ? n.children.map(textOf).join("") : "");
const cellContent = (cell: Element): ReactNode =>
  cell.children.map((c, i) =>
    c.type === "element" && c.tagName === "code" ? (
      <code key={i} className="font-mono">
        {textOf(c)}
      </code>
    ) : (
      <span key={i}>{textOf(c)}</span>
    ),
  );
const rowsOf = (section: Element | undefined) =>
  (section?.children.filter((c): c is Element => c.type === "element" && c.tagName === "tr") ?? []).map((tr) =>
    tr.children.filter((c): c is Element => c.type === "element"),
  );

/** GFM table → HeroUI Table (React Aria table: needs rows/columns, not raw DOM children). */
function MdTable({ node }: { node?: Element }) {
  const sections = node?.children.filter((c): c is Element => c.type === "element") ?? [];
  const head = rowsOf(sections.find((s) => s.tagName === "thead"))[0] ?? [];
  const body = rowsOf(sections.find((s) => s.tagName === "tbody"));
  return (
    <Table data-numeric="">
      <Table.ScrollContainer>
        <Table.Content aria-label="检查结果">
          <Table.Header>
            {head.map((th, i) => (
              <Table.Column key={i} isRowHeader={i === 0}>
                {textOf(th)}
              </Table.Column>
            ))}
          </Table.Header>
          <Table.Body>
            {body.map((cells, r) => (
              <Table.Row key={r}>
                {cells.map((td, i) => (
                  <Table.Cell key={i}>{cellContent(td)}</Table.Cell>
                ))}
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
    </Table>
  );
}

export function md(hlReady: boolean): Components {
  return {
    pre: ({ node }) => {
      const codeEl = node?.children.find((c): c is Element => c.type === "element" && c.tagName === "code");
      const cls = (codeEl?.properties?.className as string[] | undefined)?.find((c) => c.startsWith("language-"));
      const code = codeEl ? textOf(codeEl).replace(/\n$/, "") : "";
      return <CodeBlock code={code} lang={cls?.slice("language-".length) ?? "text"} hlReady={hlReady} />;
    },
    table: ({ node }) => <MdTable node={node} />,
  };
}

/* ───────────────────────── Approval card ───────────────────────── */

export function KeyHint({ keys, light }: { keys: ("command" | "option" | "enter" | "delete")[]; light?: boolean }) {
  return (
    <Kbd variant={light ? "light" : "default"} className={light ? "kbd-on-accent ml-1 text-accent-foreground" : "ml-1"}>
      {keys.map((k) => (
        <Kbd.Abbr key={k} keyValue={k} />
      ))}
    </Kbd>
  );
}

export function ApprovalCard({ state, setState }: { state: ApprovalState; setState: (s: ApprovalState) => void }) {
  const expanded = state === "pending-expanded";
  const [note, setNote] = useState("");

  if (state === "approved" || state === "denied") {
    const ok = state === "approved";
    return (
      <div className="flex items-center gap-2 py-1 text-ui" tabIndex={0} role="status">
        {ok ? <CircleCheckFill className="size-4 text-success-soft-foreground" aria-hidden="true" /> : <CircleXmarkFill className="size-4 text-muted" aria-hidden="true" />}
        <span className="font-medium">{ok ? "已允许一次" : "已拒绝"}</span>
        <code className="font-mono text-caption">{approval.command}</code>
        <span className="tabular-nums text-muted">
          {approval.agent} · {approval.resolvedAt}
        </span>
      </div>
    );
  }

  return (
    <Card className="gap-3" role="article" aria-label={`${approval.agent} › ${approval.lane}`}>
      <Card.Header className="flex-row items-center gap-2">
        <Avatar size="sm">
          <Avatar.Fallback>{approval.mono}</Avatar.Fallback>
        </Avatar>
        <Card.Title>
          {approval.agent} › {approval.lane}
        </Card.Title>
        <span className="ml-auto flex items-center gap-1.5">
          <Chip size="sm" color="warning" variant="soft">
            <Chip.Label>外部</Chip.Label>
          </Chip>
          <Chip size="sm" variant="soft">
            <Chip.Label>超出范围</Chip.Label>
          </Chip>
          <time className="text-caption text-muted">{approval.time}</time>
        </span>
      </Card.Header>
      <Card.Content className="gap-1">
        <code className="rounded-lg bg-surface-secondary px-2.5 py-1.5 font-mono text-code [overflow-wrap:anywhere]">$ {approval.command}</code>
        <Card.Description>{approval.impact}</Card.Description>
      </Card.Content>
      <Card.Footer className="flex-col items-stretch gap-3">
        <div className="flex items-center gap-2">
          <Button variant="primary" size="sm" onPress={() => setState("approved")}>
            允许一次
            <KeyHint keys={["command", "enter"]} light />
          </Button>
          <Button variant="tertiary" size="sm" onPress={() => setState("approved")}>
            本任务内允许
            <KeyHint keys={["option", "command", "enter"]} />
          </Button>
          <Button variant="tertiary" size="sm" onPress={() => setState("denied")}>
            拒绝
            <KeyHint keys={["command", "delete"]} />
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            className="ml-auto"
            aria-label="详情"
            aria-expanded={expanded}
            aria-controls="approval-details"
            onPress={() => setState(expanded ? "pending" : "pending-expanded")}
          >
            <ChevronDown className={expanded ? "rotate-180 transition-transform" : "transition-transform"} />
          </Button>
        </div>
        {expanded && (
          <div id="approval-details" className="flex flex-col gap-3">
            <Separator />
            <ul className="flex flex-col gap-2 text-ui">
              {approval.reasons.map((r) => (
                <li key={r.type} className="flex items-center gap-2">
                  <Chip size="sm" color={r.type === "external" ? "warning" : "default"} variant="soft" className="w-24 justify-center">
                    <Chip.Label>{r.label}</Chip.Label>
                  </Chip>
                  {r.text}
                </li>
              ))}
            </ul>
            <ul className="flex flex-col gap-1 text-ui">
              {approval.commits.map(([sha, msg]) => (
                <li key={sha} className="flex items-baseline gap-3">
                  <code className="font-mono text-caption text-muted">{sha}</code>
                  {msg}
                </li>
              ))}
            </ul>
            <Input
              aria-label={`给 ${approval.agent} 的备注`}
              placeholder={`给 ${approval.agent} 的备注，↩ 拒绝`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && setState("denied")}
              fullWidth
            />
          </div>
        )}
      </Card.Footer>
    </Card>
  );
}

/* ───────────────────────── Thread ───────────────────────── */

function Thread({
  view,
  live,
  approvalState,
  setApprovalState,
  hlReady,
}: {
  view: ViewState;
  live: boolean;
  approvalState: ApprovalState;
  setApprovalState: (s: ApprovalState) => void;
  hlReady: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const owner = useRef<HTMLLIElement>(null);
  const components = md(hlReady);

  // Stick to the bottom while content settles (RAC table and Shiki render after the first pass);
  // trace-expanded keeps the owner message at the top instead.
  const content = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    const list = content.current;
    if (!el || !list) return;
    const place = () => {
      if (view === "trace-expanded") owner.current?.scrollIntoView({ block: "start" });
      else el.scrollTop = el.scrollHeight;
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(list);
    const stop = () => ro.disconnect(); // the owner takes over once they scroll
    el.addEventListener("wheel", stop, { once: true, passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", stop);
    };
  }, [view, hlReady]);

  return (
    <ScrollShadow ref={scroller} className="min-h-0 flex-1" size={48}>
      <ol ref={content} className="mx-auto flex w-full max-w-[820px] flex-col gap-6 px-6 py-6">
        <li role="separator" aria-label="今天" className="flex items-center gap-3 text-caption text-muted">
          <Separator className="flex-1" />
          今天
          <Separator className="flex-1" />
        </li>
        <li ref={owner} className="flex scroll-mt-6 flex-col items-end gap-1">
          <div className="bubble max-w-[min(75%,calc(40em+2rem))] rounded-2xl bg-bubble px-4 py-2.5 text-msg text-bubble-foreground">{C.owner.text}</div>
          <time className="text-caption text-muted">{C.owner.time}</time>
        </li>
        {view === "idle" && (
          <li role="separator" aria-label="新消息" className="flex items-center gap-3 text-caption text-danger-soft-foreground">
            <Separator className="flex-1" />
            新消息
            <Separator className="flex-1" />
          </li>
        )}
        <li className="flex gap-3" aria-busy={live}>
          <Avatar size="sm">
            <Avatar.Fallback>{C.bot.mono}</Avatar.Fallback>
          </Avatar>
          <div className="flex min-w-0 max-w-[640px] flex-1 flex-col gap-3">
            <div className="flex items-baseline gap-2 text-ui">
              <span className="font-medium">{C.bot.name}</span>
              <time className="text-caption text-muted">{C.bot.time}</time>
            </div>
            <Trace live={live} initiallyOpen={view === "trace-expanded"} />
            <Typography.Prose>
              <Markdown remarkPlugins={[remarkGfm]} components={components}>
                {markdownBody}
              </Markdown>
            </Typography.Prose>
            <ApprovalCard state={approvalState} setState={setApprovalState} />
            <Typography.Prose>
              <p>
                {markdownTail(live)}
                {live && <span className="caret" aria-hidden="true" />}
              </p>
            </Typography.Prose>
            {!live && (
              <div className="flex items-center gap-1" role="toolbar" aria-label="消息操作">
                <Tooltip delay={200}>
                  <Button isIconOnly size="sm" variant="ghost" aria-label="复制">
                    <Copy />
                  </Button>
                  <Tooltip.Content>复制</Tooltip.Content>
                </Tooltip>
                <Tooltip delay={200}>
                  <Button isIconOnly size="sm" variant="ghost" aria-label="重试">
                    <ArrowRotateLeft />
                  </Button>
                  <Tooltip.Content>重试</Tooltip.Content>
                </Tooltip>
                <Button size="sm" variant="ghost">
                  <ArrowShapeTurnUpLeft />
                  追问
                </Button>
                <time className="ml-1 text-caption text-muted">{C.bot.finishedAt}</time>
              </div>
            )}
          </div>
        </li>
      </ol>
    </ScrollShadow>
  );
}

/* ───────────────────────── Empty ───────────────────────── */

/** voice.md §2: one fixed classical line per module, its attribution, no explanatory text.
 * The composer below is the action, so the empty state adds none. The line is a hint, not content:
 * placeholder-level tone and a modest size, so it never competes with the composer (voice.md §2). */
export const emptyLine = { text: "闻道有先后，术业有专攻。", source: "韩愈《师说》" };

function EmptyView() {
  return (
    <div className="flex flex-1 items-center justify-center px-6 pb-[8vh]">
      <figure className="empty-line m-0 flex flex-col items-center gap-2 text-center">
        <blockquote className="empty-line__text m-0 text-muted">{emptyLine.text}</blockquote>
        <figcaption className="text-caption text-muted">{emptyLine.source}</figcaption>
      </figure>
    </div>
  );
}

/* ───────────────────────── Dock ───────────────────────── */

export function Dock({ view, live, empty, approvalPending, onStop }: { view: ViewState; live: boolean; empty: boolean; approvalPending: boolean; onStop: () => void }) {
  const [value, setValue] = useState(view === "idle" ? C.draft : "");
  const [attached, setAttached] = useState(!empty);
  useEffect(() => {
    setValue(view === "idle" ? C.draft : "");
    setAttached(view !== "empty");
  }, [view]);
  const canSend = value.trim().length > 0;

  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-none flex-col gap-2.5 px-6 pb-5 pt-2">
      {view === "idle" && (
        <div className="flex flex-wrap gap-2">
          {C.suggestions.idle.map((s) => (
            <Button key={s} variant="outline" size="sm">
              {s}
            </Button>
          ))}
        </div>
      )}
      <Card className="gap-2 p-3">
        {attached && (
          <div>
            <Chip size="lg" variant="secondary">
              <FileText aria-hidden="true" />
              <Chip.Label>
                {C.attachment.name} <span className="tabular-nums text-muted">{C.attachment.size}</span>
              </Chip.Label>
              <Button isIconOnly size="sm" variant="ghost" aria-label={`移除 ${C.attachment.name}`} onPress={() => setAttached(false)} className="-mr-1 size-5 min-w-5">
                <Xmark className="size-3" />
              </Button>
            </Chip>
          </div>
        )}
        <TextArea
          aria-label={`给${C.bot.name}发消息`}
          placeholder={`给${C.bot.name}发消息`}
          rows={2}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          fullWidth
          variant="secondary"
          className="resize-none border-0 bg-transparent px-1 shadow-none"
        />
        <div className="flex items-center gap-1">
          <Tooltip delay={200}>
            <Button isIconOnly size="sm" variant="ghost" aria-label="添加附件">
              <Paperclip />
            </Button>
            <Tooltip.Content>添加附件</Tooltip.Content>
          </Tooltip>
          <Dropdown>
            <Button size="sm" variant="ghost">
              <Shield />
              先问我
            </Button>
            <Dropdown.Popover>
              <Dropdown.Menu aria-label="权限模式" selectionMode="single" defaultSelectedKeys={["ask"]}>
                <Dropdown.Item id="ask" textValue="先问我">
                  <Label>先问我</Label>
                  <Dropdown.ItemIndicator />
                </Dropdown.Item>
                <Dropdown.Item id="auto" textValue="范围内自动执行">
                  <Label>范围内自动执行</Label>
                  <Dropdown.ItemIndicator />
                </Dropdown.Item>
                <Dropdown.Item id="plan" textValue="只做计划">
                  <Label>只做计划</Label>
                  <Dropdown.ItemIndicator />
                </Dropdown.Item>
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
          <span className="flex-1" />
          <Dropdown>
            <Button size="sm" variant="ghost">
              <Avatar size="sm" className="size-5">
                <Avatar.Fallback>{C.bot.mono}</Avatar.Fallback>
              </Avatar>
              {C.bot.name} · {C.bot.model}
              <ChevronDown />
            </Button>
            <Dropdown.Popover>
              <Dropdown.Menu aria-label="Bot 与模型" selectionMode="single" defaultSelectedKeys={["opus"]}>
                <Dropdown.Item id="opus" textValue={`${C.bot.name} · opus`}>
                  <Label>{C.bot.name} · opus</Label>
                  <Dropdown.ItemIndicator />
                </Dropdown.Item>
                <Dropdown.Item id="sonnet" textValue={`${C.bot.name} · sonnet`}>
                  <Label>{C.bot.name} · sonnet</Label>
                  <Dropdown.ItemIndicator />
                </Dropdown.Item>
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
          <Kbd className="mx-1">{live ? <Kbd.Content>esc</Kbd.Content> : <Kbd.Abbr keyValue="enter" />}</Kbd>
          {live ? (
            <Button isIconOnly size="sm" variant="tertiary" aria-label="停止" onPress={onStop} className="rounded-full">
              <StopFill />
            </Button>
          ) : (
            <Button isIconOnly size="sm" variant={approvalPending ? "tertiary" : "primary"} aria-label="发送" isDisabled={!canSend} onPress={() => setValue("")} className="rounded-full">
              <ArrowUp />
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}
