import type { RequestKey } from "@talktalk/protocol";

import type { AgentEvent, EffectContext, ItemStatus, RequestRef, SessionIdentity, SourceRef } from "../contract.ts";
import type { FileUpdateChange } from "./generated/v2/FileUpdateChange.ts";
import type { NetworkApprovalContext } from "./generated/v2/NetworkApprovalContext.ts";
import type { RequestPermissionProfile } from "./generated/v2/RequestPermissionProfile.ts";
import type { ToolRequestUserInputQuestion } from "./generated/v2/ToolRequestUserInputQuestion.ts";

export type ApprovalMethod =
  | "item/commandExecution/requestApproval"
  | "item/fileChange/requestApproval"
  | "item/permissions/requestApproval"
  | "item/tool/requestUserInput";
export type ResponseIntent = "accept" | "decline" | "answers";
/** Sanitized display context. Redacted or incomplete context cannot justify an automatic grant. */
export interface ActionDetails {
  readonly command?: string;
  readonly cwd?: string;
  readonly reason?: string;
  readonly grantRoot?: string;
  readonly changes?: readonly FileUpdateChange[];
  readonly network?: NetworkApprovalContext;
}
export interface RequestContext {
  readonly request: ActionDetails;
  readonly item?: ActionDetails;
  readonly problems: readonly string[];
  readonly redacted: boolean;
}
export interface RequestEntry {
  readonly requestKey: RequestKey;
  readonly request: RequestRef;
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId?: string;
  readonly approvalId?: string;
  readonly method: ApprovalMethod;
  readonly requestVersion: number;
  readonly state: "open" | "queued" | "sending" | "written" | "not_written" | "answered" | "cleared" | "ambiguous";
  readonly authorizedDecision?: ResponseIntent;
  readonly permissions?: RequestPermissionProfile;
  readonly questions?: readonly ToolRequestUserInputQuestion[];
  readonly effect?: EffectContext;
  /** Positively refused effects stay consumed even when the owner supplies a new decision. */
  readonly refusedEffects?: readonly EffectContext["outboxId"][];
  readonly writeEvidence?: HostWriteEvidence;
  readonly resolvedAt?: SourceRef;
  readonly endReason?: "abandoned_session_ended";
  readonly itemStatus?: ItemStatus;
  readonly itemInterruptedByTurn?: true;
  readonly context: RequestContext;
  readonly availableDecisions?: readonly string[];
  readonly decisionsValid: boolean;
  readonly network: boolean;
  readonly openedAt: SourceRef;
}
/** A C7 durable acceptance record in the same ordered lane journal as inbound frames. */
export interface HostWriteEvidence {
  readonly requestKey: RequestKey;
  readonly outboxId: EffectContext["outboxId"];
  readonly claimEpoch: number;
  readonly requestVersion: number;
  readonly source: SourceRef;
}
export interface ObservedItem {
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly kind: "commandExecution" | "fileChange";
  readonly detail: ActionDetails;
  readonly redacted: boolean;
}
export interface RequestSnapshot {
  readonly ended?: true;
  readonly identity: SessionIdentity;
  readonly revision: number;
  readonly journalOffset: number;
  readonly requests: readonly RequestEntry[];
  readonly items: readonly ObservedItem[];
}

/** The owning store atomically persists snapshot, cursor and normalized events under this CAS. */
export interface RequestStore {
  load(identity: SessionIdentity): Promise<RequestSnapshot | undefined>;
  commit(expectedRevision: number, next: RequestSnapshot, events: readonly AgentEvent[]): Promise<boolean>;
}

export function sameSession(left: SessionIdentity, right: SessionIdentity): boolean {
  return (
    left.laneId === right.laneId &&
    left.connEpoch === right.connEpoch &&
    left.instanceId === right.instanceId &&
    left.taskId === right.taskId &&
    left.attemptId === right.attemptId &&
    left.generation === right.generation
  );
}
export const itemKey = (item: Pick<ObservedItem, "threadId" | "turnId" | "itemId">): string =>
  JSON.stringify([item.threadId, item.turnId, item.itemId]);
