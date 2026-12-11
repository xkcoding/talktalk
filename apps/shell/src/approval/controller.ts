import {
  allowsTaskScope,
  buildApprovalAnswerCommand,
  buildApprovalResendCommand,
  effectiveApprovalTier,
  offeredApprovalActions,
  type ApprovalCardProjection,
  type ApprovalCommand,
  type ApprovalStateKey,
  type Tier12Decision,
} from "./types.ts";

export interface ApprovalDraftState {
  readonly state: ApprovalStateKey;
  readonly note: string;
  readonly expanded: boolean;
}

export function initialApprovalDraft(state: ApprovalStateKey, expanded = false): ApprovalDraftState {
  return { state, note: "", expanded: state === "superseded" || state === "expired" ? false : expanded };
}

/**
 * Reconcile local draft state (typed note, details disclosure) when the core projection moves to a
 * new approval state: superseded and expired immediately discard any typed note and collapse details.
 */
export function reconcileApprovalDraft(draft: ApprovalDraftState, nextState: ApprovalStateKey): ApprovalDraftState {
  if (nextState === "superseded" || nextState === "expired") {
    return { state: nextState, note: "", expanded: false };
  }
  if (draft.state === nextState) return draft;
  return { ...draft, state: nextState };
}

/**
 * A command the core refused, or that could not be sent: the owner may decide again. A callback
 * that returns nothing (demo, test) or an accepted outcome keeps the decision locked.
 */
export function isRefusedOutcome(outcome: unknown): boolean {
  return typeof outcome === "object" && outcome !== null && Reflect.get(outcome, "ok") === false;
}

/**
 * Resolve an owner action on an approval card into at most one command.
 * Returns null when stale, terminal, or not allowed (never retries or decides automatically).
 */
export function resolveApprovalOwnerAction(
  projection: ApprovalCardProjection,
  action: Tier12Decision | "resend",
  options: { readonly stale?: boolean; readonly busy?: boolean; readonly note?: string } = {},
): ApprovalCommand | null {
  if (options.stale === true || options.busy === true) return null;
  const { approval, attentionId } = projection;
  if (action === "resend") {
    if (approval.state !== "delivery_failed") return null;
    return buildApprovalResendCommand(approval.id);
  }
  if (approval.state !== "pending") return null;
  // Only a decision the core offered for this request (offers, tier and widening rules).
  if (!offeredApprovalActions(approval).includes(action)) return null;
  const tier = effectiveApprovalTier(approval);
  if (action === "allow_for_task" && !allowsTaskScope(approval)) return null;
  if (tier === 3) {
    if (action === "allow_for_task") return null;
    return buildApprovalAnswerCommand(attentionId, 3, action, options.note);
  }
  return buildApprovalAnswerCommand(attentionId, tier, action, options.note);
}
