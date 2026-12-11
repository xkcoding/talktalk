import type { ApprovalId, ApprovalRow, AttentionId, Decision, Infer, RiskId, StateOf, Tier } from "@talktalk/protocol";
import { tierOf } from "@talktalk/protocol";

import { type ReasonCode, type ReasonOf, type StatusKey } from "../status/registry.ts";

export type ApprovalProjectionRow = Infer<typeof ApprovalRow>;
export type ApprovalStateKey = StateOf<"approval">;
export type ApprovalStatusKey = Extract<StatusKey, `approval.${string}`>;

/** Tier 1 and 2 decisions may grant for the whole task. */
export type Tier12Decision = "allow_once" | "allow_for_task" | "deny";
/** Tier 3 decisions never carry a task-scope grant (INV-SURFACE-002). */
export type Tier3Decision = "allow_once" | "deny";
export type DecisionForTier<T extends Tier> = T extends 3 ? Tier3Decision : Tier12Decision;

export interface ApprovalAnswerCommand<T extends Tier = Tier> {
  readonly kind: "answer";
  readonly attentionId: AttentionId;
  readonly tier: T;
  readonly decision: DecisionForTier<T>;
  readonly note?: string;
}

export interface ApprovalResendCommand {
  readonly kind: "resend";
  readonly approvalId: ApprovalId;
}

export type ApprovalCommand = ApprovalAnswerCommand<1 | 2> | ApprovalAnswerCommand<3> | ApprovalResendCommand;

export interface ApprovalCardProjection {
  readonly approval: ApprovalProjectionRow;
  readonly attentionId: AttentionId;
  readonly agentName: string;
  readonly agentMono: string;
  readonly laneLabel: string;
  readonly changeId: string;
  readonly impactLine: string;
  readonly reasonLines?: Readonly<Partial<Record<RiskId, string>>>;
  readonly evidenceLines?: readonly (readonly [string, string])[];
  readonly requestedItems?: readonly string[];
  readonly resolvedAt?: string;
}

export type ApprovalActionId = "allow_once" | "allow_for_task" | "deny" | "resend";

export const APPROVAL_STATE_KEYS: readonly ApprovalStateKey[] = [
  "pending",
  "sending",
  "allowed_once",
  "allowed_for_task",
  "denied",
  "expired",
  "superseded",
  "delivery_failed",
] as const;

export function approvalStatusKey(state: ApprovalStateKey): ApprovalStatusKey {
  return `approval.${state}`;
}

export function approvalReasonCode(
  state: "expired",
  reason: string | undefined,
): ReasonOf<"approval.expired"> | undefined;
export function approvalReasonCode(
  state: "superseded",
  reason: string | undefined,
): ReasonOf<"approval.superseded"> | undefined;
export function approvalReasonCode(
  state: "delivery_failed",
  reason: string | undefined,
): ReasonOf<"approval.delivery_failed"> | undefined;
export function approvalReasonCode(state: ApprovalStateKey, reason: string | undefined): ReasonCode | undefined;
export function approvalReasonCode(state: ApprovalStateKey, reason: string | undefined): ReasonCode | undefined {
  if (reason === undefined) return undefined;
  if (state === "expired" && reason === "timeout") return "approval.expired.timeout";
  if (state === "superseded") {
    if (reason === "newer") return "approval.superseded.newer";
    if (reason === "task_ended") return "approval.superseded.task_ended";
    if (reason === "cleared") return "approval.superseded.cleared";
  }
  if (state === "delivery_failed" && reason === "agent_disconnected") {
    return "approval.delivery_failed.agent_disconnected";
  }
  return undefined;
}

/** Resolve effective tier: highest of the projection's `tier` and risk-derived tier. */
export function effectiveApprovalTier(row: Pick<ApprovalProjectionRow, "risks" | "tier">): Tier {
  const fromRisks = tierOf(row.risks);
  const clamped: Tier = row.tier >= 3 ? 3 : row.tier === 2 ? 2 : 1;
  return clamped >= fromRisks ? clamped : fromRisks;
}

/** Whether the approval represents a permission-widening request (no task-wide grant). */
export function isPermissionWidening(row: Pick<ApprovalProjectionRow, "action">): boolean {
  return row.action.kind === "sandbox_widen";
}

/** Whether the approval card may offer "本任务内允许". Never true on tier 3 or permission widening. */
export function allowsTaskScope(row: Pick<ApprovalProjectionRow, "risks" | "tier" | "offers" | "action">): boolean {
  if (effectiveApprovalTier(row) === 3) return false;
  if (isPermissionWidening(row)) return false;
  return row.offers.includes("allow_for_task");
}

/** Exact actions offered for an approval row based on its projection state and tier. */
export function offeredApprovalActions(
  row: Pick<ApprovalProjectionRow, "state" | "risks" | "tier" | "offers" | "action">,
): readonly ApprovalActionId[] {
  if (row.state === "delivery_failed") return ["resend"];
  if (row.state !== "pending") return [];
  const actions: ApprovalActionId[] = [];
  if (row.offers.includes("allow_once")) actions.push("allow_once");
  if (allowsTaskScope(row)) actions.push("allow_for_task");
  if (row.offers.includes("deny")) actions.push("deny");
  return actions;
}

export function isApprovalReceiptState(state: ApprovalStateKey): boolean {
  return state === "allowed_once" || state === "allowed_for_task" || state === "denied";
}

export function isApprovalTerminalState(state: ApprovalStateKey): boolean {
  return isApprovalReceiptState(state) || state === "expired" || state === "superseded";
}

export function buildApprovalAnswerCommand<T extends Tier>(
  attentionId: AttentionId,
  tier: T,
  decision: DecisionForTier<T>,
  note?: string,
): ApprovalAnswerCommand<T> {
  if (tier === 3 && (decision as Decision) === "allow_for_task") {
    throw new Error("INV-SURFACE-002: tier 3 approvals never carry allow_for_task");
  }
  const trimmed = note?.trim();
  return trimmed !== undefined && trimmed.length > 0
    ? { kind: "answer", attentionId, tier, decision, note: trimmed }
    : { kind: "answer", attentionId, tier, decision };
}

export function buildApprovalResendCommand(approvalId: ApprovalId): ApprovalResendCommand {
  return { kind: "resend", approvalId };
}

/** Format an approval action preview string (command, network destination, or paths). */
export function formatApprovalActionPreview(action: ApprovalProjectionRow["action"]): string {
  if (action.kind === "network") {
    const protocol = action.protocol ?? "https";
    const host = action.host ?? action.summary;
    const port = action.port !== undefined ? `:${action.port}` : "";
    return `${protocol}://${host}${port}`;
  }
  if (action.argv !== undefined && action.argv.length > 0) {
    return `$ ${action.argv.join(" ")}`;
  }
  if (action.paths !== undefined && action.paths.length > 0) {
    return action.paths.join(" · ");
  }
  return action.summary;
}

/** Parse ISO timestamp or `HH:mm` into 24-hour local `HH:mm`. */
export function formatClockHm(value: string): string {
  const trimmed = value.trim();
  if (/^\d{2}:\d{2}$/.test(trimmed)) return trimmed;
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return trimmed;
  const date = new Date(parsed);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function parseTimestampMs(iso: string): number | undefined {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
}

/** Highest-tier risk id on the approval, defaulting to `scope` when none listed. */
export function primaryRiskOf(risks: readonly RiskId[]): RiskId {
  let best: RiskId = risks[0] ?? "scope";
  let bestTier = tierOf([best]);
  for (const risk of risks) {
    const t = tierOf([risk]);
    if (t > bestTier) {
      best = risk;
      bestTier = t;
    }
  }
  return best;
}
