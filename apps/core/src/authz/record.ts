// Decision records (spec "Decision records are redacted and complete"; INV-CRED-001): what authz
// writes to the audit log for every decision and every owner answer. Argv, cwd, paths and hosts pass
// through the credentials redactor first; the decision itself was taken on the unredacted action, so a
// secret in argv still yields reason `credential`. The owner's answer is stored with the normalized
// action, so an automatic layer can be evaluated after v1 without building one now (OD6).
import type { ApprovalId, Decision as OwnerAnswer } from "@talktalk/protocol";

import type { Redactor } from "../secrets/redaction.ts";
import type { AuditEntry, JsonObject } from "../store/types.ts";
import type { Action } from "./action.ts";
import type { Decider, Decision } from "./pipeline/decide.ts";

export interface StoredAction extends JsonObject {
  readonly kind: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly paths: readonly string[];
  readonly network: {
    readonly host: string;
    readonly port: number;
    readonly protocol: string;
    readonly method: string | null;
  } | null;
  readonly interpreter: boolean;
  readonly contentDigest: string | null;
}

/** The action as it may be stored: every free-text field redacted. */
export function storedAction(action: Action, redactor: Redactor): StoredAction {
  const text = (value: string) => redactor.text(value);
  const network = action.network;
  return {
    kind: action.kind,
    argv: action.argv.map(text),
    cwd: text(action.cwd),
    paths: action.paths.map(text),
    network:
      network === undefined
        ? null
        : { host: text(network.host), port: network.port, protocol: network.protocol, method: network.method ?? null },
    interpreter: action.interpreter,
    contentDigest: action.contentDigest,
  };
}

/** The audit decider of a decision: a rule id, a grant id, pending owner, or the error code. */
export function deciderOf(decider: Decider): string {
  switch (decider.kind) {
    case "rule":
      return `rule:${decider.id}`;
    case "grant":
      return `grant:${decider.id}`;
    case "pending_owner":
      return "rule:authz.pending-owner";
    case "error":
      break;
  }
  return `code:authz.error.${decider.code}`;
}

export interface DecisionRecordInput {
  readonly decision: Decision;
  /** The action decided; absent when normalization failed. */
  readonly action: Action | undefined;
  /** The request the decision answers (requestKey or tool call id). */
  readonly requestRef: string;
  readonly mandateId: string | null;
  readonly redactor: Redactor;
}

/** One audit row per decision (INV-APPROVAL-004 names the decider; C13 writes it in its transaction). */
export function decisionAudit(input: DecisionRecordInput): AuditEntry {
  const { decision, redactor } = input;
  const refs: JsonObject = {
    mandateId: input.mandateId,
    mandateVersion: decision.mandateVersion,
    ruleSetVersion: decision.ruleSetVersion,
    reasons: decision.reasons,
    tier: decision.tier,
    options: decision.options,
    ruleIds: decision.ruleIds,
    action: input.action === undefined ? null : storedAction(input.action, redactor),
    grantPreview: decision.grantPreview === undefined ? null : redactor.text(decision.grantPreview.text),
    errorCode: decision.decider.kind === "error" ? decision.decider.code : null,
  };
  return {
    entity: "authz_decision",
    id: input.requestRef,
    to: decision.outcome,
    reason: decision.reasons.join(",") || null,
    decider: deciderOf(decision.decider),
    refs,
  };
}

/** The owner's answer stored with the normalized action it answered. */
export function answerAudit(input: {
  readonly approvalId: ApprovalId;
  readonly answer: OwnerAnswer;
  readonly action: Action;
  readonly redactor: Redactor;
}): AuditEntry {
  return {
    entity: "authz_answer",
    id: input.approvalId,
    to: input.answer,
    decider: "owner",
    refs: { action: storedAction(input.action, input.redactor) },
  };
}
