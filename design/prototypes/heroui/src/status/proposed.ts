/* Proposed status entries for the D1 screens (lanes board, review, outcome unknown, settings).
 *
 * Source: docs/architecture/overview.md §12.3. G-1, G-2, G-5 are approved by OD9; G-8, G-9, G-11 were approved as C0
 * inputs on 2026-12-10 (§12.1). NEW in D1, need the owner's approval: G-13 (awaiting_merge reason ci_failed) and G-14
 * (entity `question`: the question card, an agent's informational question answered by the owner; overview §6 "Agent asks a
 * question", attention kind `question`). Question words shared with approvals are read from the registry, not retyped.
 * They are not in system/status.json yet because that file belongs to C0 (overview §11.3), and D1 may not edit it.
 *
 * Rendered by StatusIndicator exactly like registry states: the kind fixes colour, motion and priority; label and glyph
 * are proposals. Indicators drawn from here carry `data-proposed` so tests and reviewers can see them.
 * DELETE this file when C0 writes these entries into status.json (status:check then asserts them); screens keep working
 * unchanged because they pass the same keys. */
import { REASONS, STATUS, type KindId, type ReasonCode, type StatusKey, type Where } from "../../../../system/status.ts";
import type { NodeName } from "../../../../system/icons.ts";

export type ProposedSpec = {
  gap: string;
  entity: string;
  state: string;
  label: string;
  glyph: NodeName;
  kind: KindId;
  where: readonly Where[];
  notify: boolean;
  notifyWhen?: string;
  to: readonly string[];
  reasons: readonly string[];
  defaultReason?: undefined;
  after?: { readonly ms: number; readonly label: string };
  showAfterMs?: undefined;
};

export const PROPOSED = {
  "task.finalizing": {
    gap: "G-1", entity: "task", state: "finalizing", label: "收尾中", glyph: "loader-circle", kind: "active",
    where: ["W", "H"], notify: false, to: ["task.awaiting_merge", "task.done", "task.blocked", "task.outcome_unknown"], reasons: [],
  },
  "task.awaiting_merge": {
    gap: "G-8", entity: "task", state: "awaiting_merge", label: "待合并", glyph: "git-merge", kind: "needs_owner",
    where: ["W", "H", "R"], notify: true, notifyWhen: "CI is green, or CI failed (G-13)", to: ["task.finalizing", "task.failed", "task.running"],
    reasons: ["task.awaiting_merge.ci_failed"],
  },
  "agent.ready": { gap: "G-5", entity: "agent", state: "ready", label: "就绪", glyph: "circle-check", kind: "success", where: ["W"], notify: false, to: ["agent.untested", "agent.not_logged_in", "agent.not_installed"], reasons: [] },
  "agent.not_installed": { gap: "G-5", entity: "agent", state: "not_installed", label: "未安装", glyph: "package-x", kind: "warning", where: ["W"], notify: false, to: ["agent.ready", "agent.untested"], reasons: [] },
  "agent.not_logged_in": { gap: "G-5", entity: "agent", state: "not_logged_in", label: "未登录", glyph: "log-in", kind: "warning", where: ["W"], notify: false, to: ["agent.ready"], reasons: [] },
  "question.pending": { gap: "G-14", entity: "question", state: "pending", label: "待回答", glyph: "message-circle-question-mark", kind: "needs_owner", where: ["I", "W", "R"], notify: true, to: ["question.sending", "question.superseded"], reasons: [] },
  "question.sending": {
    gap: "G-14", entity: "question", state: "sending", label: STATUS["approval.sending"].label, glyph: "loader-circle", kind: "active", where: ["I"], notify: false,
    to: ["question.answered", "question.delivery_failed"], reasons: [], after: STATUS["approval.sending"].after,
  },
  "question.answered": { gap: "G-14", entity: "question", state: "answered", label: "已回答", glyph: "circle-check", kind: "success", where: ["I", "W"], notify: false, to: [], reasons: [] },
  "question.superseded": { gap: "G-14", entity: "question", state: "superseded", label: STATUS["approval.superseded"].label, glyph: "replace", kind: "ended", where: ["I", "W"], notify: false, to: [], reasons: ["question.superseded.task_ended"] },
  "question.delivery_failed": { gap: "G-14", entity: "question", state: "delivery_failed", label: STATUS["approval.delivery_failed"].label, glyph: "triangle-exclamation-point", kind: "error", where: ["I", "W"], notify: true, to: ["question.sending"], reasons: ["question.delivery_failed.agent_disconnected"] },
  "agent.untested": { gap: "G-5", entity: "agent", state: "untested", label: "版本未验证", glyph: "flask-conical", kind: "warning", where: ["W"], notify: false, to: ["agent.ready"], reasons: [] },
} as const satisfies Record<string, ProposedSpec>;

/** Reason copy for proposed reasons; they may attach to registry states (task.blocked) or proposed ones. */
export const PROPOSED_REASONS = {
  "task.blocked.merge_conflict": "目标分支已更新，合并有冲突", // G-2
  "task.outcome_unknown.lane_host_lost": "编码代理进程中断时有一步正在执行", // G-9
  "task.outcome_unknown.archive_unconfirmed": "无法确认 OpenSpec 归档是否完整", // G-9
  "task.outcome_unknown.verify_unclear": "有副作用的检查结果不明确", // G-9
  "task.failed.agent_start": "编码代理没有启动", // G-11
  "task.failed.pr_closed": "PR 已关闭，没有合并", // G-11
  "task.awaiting_merge.ci_failed": "PR 上的 CI 没有通过", // G-13 (new)
  "question.superseded.task_ended": REASONS["approval.superseded.task_ended"], // G-14 (new)
  "question.delivery_failed.agent_disconnected": REASONS["approval.delivery_failed.agent_disconnected"], // G-14 (new)
} as const;

export type ProposedKey = keyof typeof PROPOSED;
export type ProposedReason = keyof typeof PROPOSED_REASONS;
/** Any key a screen may pass: registry states plus the proposals above. */
export type AnyStatusKey = StatusKey | ProposedKey;
/** Proposed reason codes valid for one key. */
export type ProposedReasonOf<K extends string> = Extract<ProposedReason, `${K}.${string}`>;
export type AnyReason = ReasonCode | ProposedReason;

export const isProposed = (k: string): k is ProposedKey => k in PROPOSED;
