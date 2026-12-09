/* Shared fixture for the library prototypes (antd, heroui).
 * Conversation data comes from screens/conversation/content.json; the Markdown body and the
 * approval request mirror screens/conversation/conversation.js and approval-card.view.js so
 * every prototype shows the same words. No styling here. */
import content from "../../screens/conversation/content.json";

export const C = content;

export type ViewState = "streaming" | "idle" | "trace-expanded" | "empty";
export type ApprovalState = "pending" | "pending-expanded" | "approved" | "denied";
export type Theme = "light" | "dark";

const params = new URLSearchParams(location.search);
const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  const v = params.get(key) as T | null;
  return v && allowed.includes(v) ? v : fallback;
};

export const initialState = pick<ViewState>("state", ["streaming", "idle", "trace-expanded", "empty"], "streaming");
export const initialApproval = pick<ApprovalState>("approval", ["pending", "pending-expanded", "approved", "denied"], "pending");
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
    ? { text: C.trace.live.summary, count: `step ${n} of ${n}` }
    : { text: C.trace.done.summary, count: `${n} steps` };
}

export const markdownBody = [
  "### approval-relay is ready to ship",
  "",
  "All 6 tasks in `add-approval-relay` are verified against their checks.",
  "",
  "- Decisions are stored **before** delivery, so a crash never loses an answer.",
  "- Expired requests flatten in place; `bun test` caught one leak, now fixed.",
  "- Lane routing is documented in `docs/relay.md`.",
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
  "| Check | Result | Time |",
  "| --- | --- | ---: |",
  ...C.checks.map(([c, r, t]) => `| \`${c}\` | ${r} | ${t} |`),
].join("\n");

export const codeFile = "decision.ts";

export function markdownTail(live: boolean) {
  const base = "Codex is waiting on the push above. Once you allow it I’ll open the review request and ask Reviewer for a second";
  return live ? base : `${base} opinion.`;
}

export const approval = {
  agent: "Codex",
  mono: "Cx",
  lane: "approval-relay",
  time: "14:02",
  command: "git push origin change/add-approval-relay",
  impact: "3 commits → github.com/xkcoding/talktalk",
  reasons: [
    { type: "external" as const, label: "External", text: "Visible outside this Mac" },
    { type: "scope" as const, label: "Outside scope", text: "Lane scope: local edits and tests" },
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
    { id: "architect", name: "Architect", mono: "Ar", current: true },
    { id: "researcher", name: "Researcher", mono: "Re", working: true },
    { id: "reviewer", name: "Reviewer", mono: "Rv", unread: 2 },
    { id: "digest", name: "Digest", mono: "Di" },
  ],
  groups: [{ id: "core", name: "talktalk core", mono: "tc", unread: 5, working: true }],
  owner: { name: "You", mono: "YS" },
};

export const lanes = [
  { id: "approval-relay", agent: "Codex", status: "waiting on you" },
  { id: "ci-matrix", agent: "Claude Code", status: "running" },
];
