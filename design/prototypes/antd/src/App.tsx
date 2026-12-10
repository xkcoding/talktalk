import { useEffect, useMemo, useRef, useState } from "react";
import {
  Actions,
  Bubble,
  CodeHighlighter,
  Conversations,
  FileCard,
  Prompts,
  Sender,
  Think,
  ThoughtChain,
  Welcome,
  XProvider,
} from "@ant-design/x";
import type { BubbleItemType, BubbleListProps, ConversationItemType, ThoughtChainItemType } from "@ant-design/x";
import XMarkdown from "@ant-design/x-markdown";
import type { ComponentProps as MdComponentProps } from "@ant-design/x-markdown";
import { Avatar, Badge, Button, Card, Divider, Dropdown, Flex, Input, Tag, Tooltip, Typography, theme as antdTheme } from "antd";
import {
  CheckCircleFilled,
  CloseCircleFilled,
  CodeOutlined,
  CopyOutlined,
  DownOutlined,
  EditOutlined,
  FileTextOutlined,
  GlobalOutlined,
  MessageOutlined,
  PaperClipOutlined,
  PlusOutlined,
  RedoOutlined,
  RobotOutlined,
  SafetyOutlined,
  UnorderedListOutlined,
  UpOutlined,
} from "@ant-design/icons";
import { PrismLight } from "react-syntax-highlighter";
import tsLang from "react-syntax-highlighter/dist/esm/languages/prism/typescript";
import bashLang from "react-syntax-highlighter/dist/esm/languages/prism/bash";
import diffLang from "react-syntax-highlighter/dist/esm/languages/prism/diff";
import { oneDark, oneLight } from "react-syntax-highlighter/dist/esm/styles/prism";
import {
  C,
  approval,
  codeFile,
  initialApproval,
  initialState,
  initialTheme,
  lanes,
  markdownBody,
  markdownTail,
  rail,
  steps,
  traceSummary,
  type ApprovalState,
  type StepView,
  type Theme,
  type ViewState,
} from "../../shared/fixture";
import { RISKS, STATUS } from "../../../system/status.ts";

const { Text } = Typography;

// CodeHighlighter lazy-loads Prism languages with a bare-specifier template import() that Vite
// cannot resolve; registering them on the shared PrismLight instance up front makes them work.
PrismLight.registerLanguage("typescript", tsLang);
PrismLight.registerLanguage("bash", bashLang);
PrismLight.registerLanguage("diff", diffLang);

const stepIcon: Record<string, React.ReactNode> = {
  files: <FileTextOutlined />,
  globe: <GlobalOutlined />,
  terminal: <CodeOutlined />,
  "file-pen-line": <EditOutlined />,
  "list-checks": <UnorderedListOutlined />,
  bot: <RobotOutlined />,
};

export function App() {
  const [themeName] = useState<Theme>(initialTheme);
  const dark = themeName === "dark";

  useEffect(() => {
    document.documentElement.dataset.theme = themeName;
    document.documentElement.style.colorScheme = themeName;
    document.documentElement.dataset.ready = ""; // screenshot harness waits for this
  }, [themeName]);

  return (
    <XProvider theme={{ algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm }}>
      <Screen themeName={themeName} />
    </XProvider>
  );
}

function Screen({ themeName }: { themeName: Theme }) {
  const { token } = antdTheme.useToken();
  const [view, setView] = useState<ViewState>(initialState);
  const [approvalState, setApprovalState] = useState<ApprovalState>(initialApproval);
  const live = view === "streaming" || view === "trace-expanded";
  const empty = view === "empty";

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
    <div className="window" style={{ background: token.colorBgContainer, color: token.colorText }}>
      <aside className="rail" style={{ background: token.colorBgLayout, borderRight: `1px solid ${token.colorBorderSecondary}` }}>
        <div className="rail__top">
          <span className="traffic" aria-hidden="true">
            <i /> <i /> <i />
          </span>
        </div>
        <Rail onNew={() => setView("empty")} />
        <div className="rail__bottom">
          <Avatar size="small" style={{ background: token.colorPrimaryBg, color: token.colorPrimaryText }}>
            {rail.owner.mono}
          </Avatar>
        </div>
      </aside>

      <main className="main">
        <TitleBar empty={empty} />
        <div className="chat">
          {empty ? (
            <EmptyState />
          ) : (
            <Thread view={view} live={live} approvalState={approvalState} setApprovalState={setApprovalState} themeName={themeName} />
          )}
        </div>
        <Dock view={view} live={live} empty={empty} onStop={() => setView("idle")} />
      </main>
    </div>
  );
}

function Rail({ onNew }: { onNew: () => void }) {
  const items: ConversationItemType[] = [
    ...rail.bots.map((b) => ({
      key: b.id,
      group: "Bots",
      icon: <Avatar size={24}>{b.mono}</Avatar>,
      "aria-label": [b.name, b.working ? "working" : "", b.unread ? `${b.unread} unread` : ""].filter(Boolean).join(", "),
      label: (
        <Flex justify="space-between" align="center" gap={8}>
          <span>{b.name}</span>
          {b.working ? <Badge status="processing" /> : b.unread ? <Badge count={b.unread} size="small" /> : null}
        </Flex>
      ),
    })),
    ...rail.groups.map((g) => ({
      key: g.id,
      group: "Groups",
      icon: <Avatar size={24} shape="square">{g.mono}</Avatar>,
      "aria-label": `${g.name}, working, ${g.unread} unread`,
      label: (
        <Flex justify="space-between" align="center" gap={8}>
          <span>{g.name}</span>
          <Flex align="center" gap={6}>
            <Badge status="processing" />
            <Badge count={g.unread} size="small" />
          </Flex>
        </Flex>
      ),
    })),
  ];
  return (
    <Conversations
      className="rail__list"
      items={items}
      defaultActiveKey="architect"
      groupable
      creation={{ label: "New conversation", icon: <PlusOutlined />, onClick: onNew }}
    />
  );
}

function TitleBar({ empty }: { empty: boolean }) {
  const { token } = antdTheme.useToken();
  return (
    <header className="titlebar" style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
      <Flex align="center" gap={10}>
        <Avatar size="small">{C.bot.mono}</Avatar>
        <Text strong>Architect</Text>
        <Text type="secondary">{empty ? "new conversation" : `private · ${C.bot.model}`}</Text>
      </Flex>
      <Tooltip
        title={
          <Flex vertical gap={2}>
            {lanes.map((l) => (
              <span key={l.id}>
                {l.agent} › {l.id} — {STATUS[l.state].label}
              </span>
            ))}
          </Flex>
        }
      >
        <Tag variant="filled" aria-label="2 lanes running">
          <Badge status="processing" text={`${lanes.length} lanes`} />
        </Tag>
      </Tooltip>
    </header>
  );
}

function stepTitle(s: StepView) {
  const statusWord = s.status === "running" ? `running · ${s.time}` : s.status === "fixed" ? `failed → fixed · ${s.time}` : s.time;
  return (
    <Flex gap={8} align="baseline" wrap>
      <span>{s.title}</span>
      {s.note && <Text type="secondary">{s.note}</Text>}
      <Text type="secondary">· {statusWord}</Text>
    </Flex>
  );
}

function StepDetail({ s }: { s: StepView }) {
  const d = s.detail;
  switch (d.kind) {
    case "paths":
      return (
        <Flex vertical gap={2}>
          {d.items!.map((p) => (
            <Text key={p} code>
              {p}
            </Text>
          ))}
        </Flex>
      );
    case "sources":
      return (
        <Flex gap={6} wrap>
          {d.items!.map((h, i) => (
            <Tag key={h}>
              {i + 1} · {h}
            </Tag>
          ))}
        </Flex>
      );
    case "output":
      return <CodeHighlighter lang="bash" header={false}>{d.lines!.map(([, l]) => l).join("\n")}</CodeHighlighter>;
    case "diff":
      return <CodeHighlighter lang="diff" header={false}>{d.lines!.map(([op, l]) => `${op} ${l}`).join("\n")}</CodeHighlighter>;
    default:
      return d.mono ? <Text code>{d.text}</Text> : <Text type="secondary">{d.text}</Text>;
  }
}

function Trace({ live, initiallyOpen }: { live: boolean; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [lines, setLines] = useState<string[]>(initiallyOpen ? ["t-test"] : []);
  const summary = traceSummary(live);
  const items: ThoughtChainItemType[] = steps(live).map((s) => ({
    key: s.id,
    icon: stepIcon[s.icon],
    title: stepTitle(s),
    status: s.status === "running" ? "loading" : "success",
    collapsible: true,
    content: <StepDetail s={s} />,
  }));
  return (
    <Think title={`${summary.text} · ${summary.count}`} loading={live} expanded={open} onExpand={setOpen}>
      <ThoughtChain items={items} expandedKeys={lines} onExpand={(keys) => setLines(keys as string[])} line="dashed" />
    </Think>
  );
}

function makeCodeBlock(dark: boolean) {
  return function CodeBlock(props: MdComponentProps) {
    const { block, lang, children } = props;
    if (!block) return <code>{children}</code>;
    const highlightStyle = dark ? oneDark : oneLight;
    return (
      <CodeHighlighter lang={lang === "ts" ? "typescript" : lang} header={<Text type="secondary">{lang} · {codeFile}</Text>} highlightProps={{ style: highlightStyle }}>
        {String(children).replace(/\n$/, "")}
      </CodeHighlighter>
    );
  };
}

function ApprovalCard({ state, setState }: { state: ApprovalState; setState: (s: ApprovalState) => void }) {
  const { token } = antdTheme.useToken();
  const expanded = state === "pending-expanded";
  const [note, setNote] = useState("");

  if (state === "approved" || state === "denied") {
    const ok = state === "approved";
    return (
      <Flex align="center" gap={8} className="receipt" tabIndex={0} role="status">
        {ok ? <CheckCircleFilled style={{ color: token.colorSuccess }} /> : <CloseCircleFilled style={{ color: token.colorTextTertiary }} />}
        <Text strong>{ok ? "Allowed once" : "Denied"}</Text>
        <Text code>{approval.command}</Text>
        <Text type="secondary">
          {approval.agent} · {approval.resolvedAt}
        </Text>
      </Flex>
    );
  }

  return (
    <Card
      size="small"
      className="approval"
      role="article"
      aria-label={`${approval.agent} › ${approval.lane}`}
      title={
        <Flex align="center" gap={8}>
          <Avatar size={22} style={{ fontSize: 11 }}>
            {approval.mono}
          </Avatar>
          <Text strong>
            {approval.agent} › {approval.lane}
          </Text>
        </Flex>
      }
      extra={
        <Flex align="center" gap={6}>
          <Tag color="warning" variant="filled">
            external
          </Tag>
          <Tag variant="filled">outside scope</Tag>
          <Text type="secondary">{approval.time}</Text>
        </Flex>
      }
    >
      <Flex vertical gap={6}>
        <Text code className="approval__cmd">
          $ {approval.command}
        </Text>
        <Text type="secondary">{approval.impact}</Text>
        <Flex gap={8} align="center" style={{ marginTop: 6 }}>
          <Button type="primary" onClick={() => setState("approved")}>
            Allow once <Text keyboard className="kbd-on-primary">⌘↩</Text>
          </Button>
          <Button onClick={() => setState("approved")}>
            Allow for task <Text keyboard>⌥⌘↩</Text>
          </Button>
          <Button onClick={() => setState("denied")}>
            Deny <Text keyboard>⌘⌫</Text>
          </Button>
          <span style={{ flex: 1 }} />
          <Button
            type="text"
            icon={expanded ? <UpOutlined /> : <DownOutlined />}
            aria-label="Details"
            aria-expanded={expanded}
            aria-controls="approval-details"
            onClick={() => setState(expanded ? "pending" : "pending-expanded")}
          />
        </Flex>
        {expanded && (
          <div id="approval-details">
            <Divider style={{ margin: "8px 0 10px" }} />
            <Flex vertical gap={8}>
              {approval.reasons.map((r) => (
                <Flex key={r.type} gap={8} align="center">
                  <Tag color={r.type === "external" ? "warning" : undefined} variant="filled" style={{ minWidth: 92, textAlign: "center" }}>
                    {RISKS[r.type].label}
                  </Tag>
                  <Text>{r.text}</Text>
                </Flex>
              ))}
              <Flex vertical gap={2} style={{ marginTop: 4 }}>
                {approval.commits.map(([sha, msg]) => (
                  <Flex key={sha} gap={10}>
                    <Text code>{sha}</Text>
                    <Text>{msg}</Text>
                  </Flex>
                ))}
              </Flex>
              <Input
                aria-label={`Note for ${approval.agent}`}
                placeholder={`Note for ${approval.agent} — ↩ to deny`}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onPressEnter={() => setState("denied")}
                style={{ marginTop: 4 }}
              />
            </Flex>
          </div>
        )}
      </Flex>
    </Card>
  );
}

function Thread({
  view,
  live,
  approvalState,
  setApprovalState,
  themeName,
}: {
  view: ViewState;
  live: boolean;
  approvalState: ApprovalState;
  setApprovalState: (s: ApprovalState) => void;
  themeName: Theme;
}) {
  const { token } = antdTheme.useToken();
  const dark = themeName === "dark";
  const listRef = useRef<React.ComponentRef<typeof Bubble.List>>(null);
  const codeComponents = useMemo(() => ({ code: makeCodeBlock(dark) }), [dark]);
  const mdClass = dark ? "x-markdown-dark" : "x-markdown-light";

  useEffect(() => {
    // trace-expanded: owner message at the top; otherwise newest at the bottom.
    const id = requestAnimationFrame(() =>
      listRef.current?.scrollTo(view === "trace-expanded" ? { key: "owner", block: "start" } : { top: "bottom" }),
    );
    return () => cancelAnimationFrame(id);
  }, [view]);

  const botBody = (
    <Flex vertical gap={12} className="bot-body">
      <Trace key={view} live={live} initiallyOpen={view === "trace-expanded"} />
      <XMarkdown className={mdClass} content={markdownBody} components={codeComponents} />
      <ApprovalCard state={approvalState} setState={setApprovalState} />
      <XMarkdown className={mdClass} content={markdownTail(live)} streaming={{ hasNextChunk: live, tail: live }} />
    </Flex>
  );

  const items: BubbleItemType[] = [
    { key: "d-today", role: "divider", content: "Today" },
    {
      key: "owner",
      role: "user",
      content: C.owner.text,
      footer: <Text type="secondary">{C.owner.time}</Text>,
    },
    ...(view === "idle" ? [{ key: "d-new", role: "divider", content: <Text type="danger">New</Text> } as BubbleItemType] : []),
    {
      key: "bot",
      role: "ai",
      content: "",
      contentRender: () => botBody,
      status: live ? "updating" : "success",
      "aria-busy": live,
      header: (
        <Flex gap={8} align="baseline">
          <Text strong>Architect</Text>
          <Text type="secondary">{C.bot.time}</Text>
        </Flex>
      ),
      footer: live ? undefined : (
        <Flex align="center" gap={4}>
          <Actions
            items={[
              { key: "copy", icon: <CopyOutlined />, label: "Copy" },
              { key: "retry", icon: <RedoOutlined />, label: "Retry" },
              { key: "follow", icon: <MessageOutlined />, label: "Follow up" },
            ]}
          />
          <Text type="secondary">{C.bot.finishedAt}</Text>
        </Flex>
      ),
    },
  ];

  return (
    <Bubble.List
      ref={listRef}
      className="thread"
      items={items}
      role={{
        user: { placement: "end" },
        ai: { placement: "start", variant: "borderless", avatar: <Avatar>{C.bot.mono}</Avatar> },
        // RoleType's string index signature rejects `divider.dividerProps` (x 2.10 typing bug), hence the cast.
        divider: { dividerProps: { plain: true, style: { color: token.colorTextTertiary } } },
      } as unknown as BubbleListProps["role"]}
    />
  );
}

function EmptyState() {
  return (
    <div className="empty">
      <Welcome
        variant="borderless"
        icon={<Avatar size={56}>{C.bot.mono}</Avatar>}
        title="Architect"
        description={C.welcome}
      />
      <Prompts
        items={C.suggestions.empty.map((s) => ({ key: s, label: s }))}
        wrap
        styles={{ list: { justifyContent: "center" } }}
      />
    </div>
  );
}

function Dock({ view, live, empty, onStop }: { view: ViewState; live: boolean; empty: boolean; onStop: () => void }) {
  const [value, setValue] = useState(view === "idle" ? C.draft : "");
  const [attached, setAttached] = useState(!empty);
  useEffect(() => {
    setValue(view === "idle" ? C.draft : "");
    setAttached(view !== "empty");
  }, [view]);

  return (
    <div className="dock">
      {view === "idle" && (
        <Prompts className="suggestions" items={C.suggestions.idle.map((s) => ({ key: s, label: s }))} wrap />
      )}
      <Sender
        value={value}
        onChange={(v) => setValue(v)}
        loading={live}
        onCancel={onStop}
        onSubmit={() => setValue("")}
        placeholder="Message Architect"
        autoSize={{ minRows: 2, maxRows: 6 }}
        header={
          attached ? (
            <Sender.Header open closable={false}>
              <FileCard.List
                size="small"
                items={[{ name: C.attachment.name, description: C.attachment.size, icon: "markdown" }]}
                removable
                onRemove={() => setAttached(false)}
              />
            </Sender.Header>
          ) : (
            false
          )
        }
        suffix={false}
        footer={(_, { components }) => {
          const { SendButton, LoadingButton } = components;
          return (
            <Flex justify="space-between" align="center">
              <Flex gap={2} align="center">
                <Button type="text" icon={<PaperClipOutlined />} aria-label="Attach" />
                <Dropdown
                  menu={{
                    selectable: true,
                    defaultSelectedKeys: ["ask"],
                    items: [
                      { key: "ask", label: "Ask first" },
                      { key: "auto", label: "Auto in scope" },
                      { key: "plan", label: "Plan only" },
                    ],
                  }}
                >
                  <Button type="text" icon={<SafetyOutlined />}>
                    Ask first
                  </Button>
                </Dropdown>
              </Flex>
              <Flex gap={8} align="center">
                <Dropdown
                  menu={{
                    selectable: true,
                    defaultSelectedKeys: ["opus"],
                    items: [
                      { key: "opus", label: "Architect · opus" },
                      { key: "sonnet", label: "Architect · sonnet" },
                    ],
                  }}
                >
                  <Button type="text">
                    <Avatar size={18} style={{ fontSize: 10 }}>
                      {C.bot.mono}
                    </Avatar>
                    Architect · {C.bot.model}
                    <DownOutlined style={{ fontSize: 10 }} />
                  </Button>
                </Dropdown>
                <Text keyboard>{live ? "esc" : "↩"}</Text>
                {live ? <LoadingButton aria-label="Stop" /> : <SendButton aria-label="Send" disabled={!value.trim()} />}
              </Flex>
            </Flex>
          );
        }}
      />
    </div>
  );
}
