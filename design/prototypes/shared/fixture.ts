/* Shared fixture for the library prototypes (antd, heroui).
 * Conversation data comes from screens/conversation/content.json; the Markdown body and the
 * approval request mirror screens/conversation/conversation.js and approval-card.view.js so
 * every prototype shows the same words. UI copy is Simplified Chinese (vision D-016, system/voice.md);
 * code, commands, file names, commit hashes and model ids stay as-is. No styling here. */
import content from "../../screens/conversation/content.json";
import type { RiskId, StatusKey } from "../../system/status.ts";

export const C = content;

export type ViewState = "streaming" | "idle" | "trace-expanded" | "empty";
/** approved = allowed once; approved-task = allowed for the task. */
export type ApprovalState = "pending" | "pending-expanded" | "approved" | "approved-task" | "denied";
export type Theme = "light" | "dark";

const params = new URLSearchParams(location.search);
const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  const v = params.get(key) as T | null;
  return v && allowed.includes(v) ? v : fallback;
};

export const initialState = pick<ViewState>("state", ["streaming", "idle", "trace-expanded", "empty"], "streaming");
export const initialApproval = pick<ApprovalState>("approval", ["pending", "pending-expanded", "approved", "approved-task", "denied"], "pending");
export const initialTheme: Theme =
  (params.get("theme") as Theme | null) ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

export type Step = (typeof content.steps)[number];
export type StepView = { id: string; icon: string; title: string; note?: string; status: "running" | "done" | "fixed"; time: string; detail: Step["detail"] };

/** Steps as shown: while live, the last step is still running. */
export function steps(live: boolean): StepView[] {
  return C.steps.map((s) => {
    const liveOverride = live && "live" in s && s.live ? s.live : null;
    return {
      id: s.id,
      icon: s.icon,
      title: s.title,
      note: "note" in s ? s.note : undefined,
      status: (liveOverride ? "running" : s.status) as StepView["status"],
      time: liveOverride ? liveOverride.time : s.time,
      detail: s.detail,
    };
  });
}

export function traceSummary(live: boolean) {
  const n = C.steps.length;
  return live
    ? { text: C.trace.live.summary, count: `第 ${n}/${n} 步` }
    : { text: C.trace.done.summary, count: `共 ${n} 步` };
}

export const markdownBody = [
  "### approval-relay 可以发布了",
  "",
  "`add-approval-relay` 的 6 个任务都已对照检查项验证通过。",
  "",
  "- 决定**先**落盘再投递，进程崩溃也不会丢失答复。",
  // status-literal-ok: Bot reply prose (message content, not UI copy)
  "- 过期请求原地收起；`bun test` 抓到一处泄漏，已修复。",
  "- 路由规则已写进 `docs/relay.md`。",
  "",
  "```ts",
  "// expiry is checked before anything is stored",
  "export async function decide(req: Approval, d: Decision) {",
  "  if (req.expiresAt < Date.now()) return expire(req);",
  "  await store.put(req.id, { ...d, at: Date.now() });",
  "  return lanes.get(req.lane).deliver(d);",
  "}",
  "```",
  "",
  "| 检查 | 结果 | 耗时 |",
  "| --- | --- | ---: |",
  ...C.checks.map(([c, r, t]) => `| \`${c}\` | ${r} | ${t} |`),
].join("\n");

export const codeFile = "decision.ts";

export function markdownTail(live: boolean) {
  const base = "Codex 在等你批准上面的推送。批准后我会发起评审请求，再请评审出一份第二";
  return live ? base : `${base}意见。`;
}

export const approval = {
  agent: "Codex",
  mono: "Cx",
  lane: "approval-relay",
  time: "14:02",
  command: "git push origin change/add-approval-relay",
  impact: "3 个提交 → github.com/xkcoding/talktalk",
  // Risk words, glyphs and colours come from the status registry (system/status.json `risks`).
  reasons: [
    { type: "external" as RiskId, text: "这台 Mac 之外可见" },
    { type: "scope" as RiskId, text: "任务范围：本地编辑和测试" },
  ],
  commits: [
    ["a41c9e2", "feat(relay): persist decision before delivery"],
    ["7d03b18", "test(relay): cover expired approvals"],
    ["e5f2a90", "docs(relay): document lane routing"],
  ] as const,
  resolvedAt: "14:03",
};

export const rail = {
  bots: [
    { id: "architect", name: "架构师", mono: "架", current: true },
    { id: "researcher", name: "研究员", mono: "研", working: true },
    { id: "reviewer", name: "评审", mono: "评", unread: 2 },
    { id: "digest", name: "简报", mono: "简" },
  ],
  groups: [{ id: "core", name: "躬行核心", mono: "躬", unread: 5, working: true }],
  owner: { name: "我", mono: "我" },
};

// State words come from the status registry (system/status.json); data carries only the key.
export const lanes: { id: string; agent: string; state: StatusKey }[] = [
  { id: "approval-relay", agent: "Codex", state: "task.waiting_approval" },
  { id: "ci-matrix", agent: "Claude Code", state: "task.running" },
];
