import { isPlainObject } from "@talktalk/protocol";

import { decisionAllowed, refuse, type AgentDecision, type EffectContext, type OpResult } from "../contract.ts";
import type { CommandExecutionRequestApprovalResponse } from "./generated/v2/CommandExecutionRequestApprovalResponse.ts";
import type { FileChangeRequestApprovalResponse } from "./generated/v2/FileChangeRequestApprovalResponse.ts";
import type { GrantedPermissionProfile } from "./generated/v2/GrantedPermissionProfile.ts";
import type { PermissionsRequestApprovalResponse } from "./generated/v2/PermissionsRequestApprovalResponse.ts";
import type { ToolRequestUserInputResponse } from "./generated/v2/ToolRequestUserInputResponse.ts";
import { permissionProfile, permissionSubset } from "./permission-profile.ts";
import type { RequestEntry } from "./request-state.ts";
import type { ResponsePorts, ResponseReceipt } from "./resolution.ts";
import { PERMISSION_METHOD, QUESTION_METHOD } from "./structured-requests.ts";

export interface NetworkDestination {
  readonly host: string;
  readonly protocol: string;
  readonly port: number | null;
}
export type DecisionAuthorization =
  | {
      readonly kind: "decision";
      readonly by: "owner" | "grant" | "rule" | "timer";
      readonly decision: AgentDecision;
      readonly network?: NetworkDestination;
      readonly releasesDestination?: true;
    }
  | {
      readonly kind: "permissions";
      readonly by: "owner";
      readonly permissions: GrantedPermissionProfile;
      readonly scope: "turn";
    }
  | { readonly kind: "answers"; readonly by: "owner"; readonly answers: Readonly<Record<string, readonly string[]>> };
export type DecisionResponse =
  | CommandExecutionRequestApprovalResponse
  | FileChangeRequestApprovalResponse
  | PermissionsRequestApprovalResponse
  | ToolRequestUserInputResponse;

function sameDestination(
  entry: RequestEntry,
  authorization: Extract<DecisionAuthorization, { kind: "decision" }>,
  observed?: NetworkDestination,
): boolean {
  const wire = entry.context.request.network,
    grant = authorization.network;
  if (wire === undefined || grant === undefined || authorization.releasesDestination !== true) return false;
  const destination = observed ?? { ...wire, port: null };
  if (
    destination.host !== wire.host ||
    destination.protocol !== wire.protocol ||
    (destination.port !== null &&
      (!Number.isSafeInteger(destination.port) || destination.port < 1 || destination.port > 65535))
  )
    return false;
  return (
    destination.host === grant.host &&
    destination.protocol === grant.protocol &&
    destination.port === grant.port &&
    (destination.port !== null || authorization.by === "owner")
  );
}

/** This renders an already-current C9/C13 decision. It never creates a grant or broadens its scope. */
export function decisionResponse(
  entry: RequestEntry,
  authorization: DecisionAuthorization,
  destination?: NetworkDestination,
): OpResult<DecisionResponse> {
  const denied = (reason: string) => refuse("unsupported", reason, entry.requestKey);
  if (entry.state !== "sending" || entry.effect === undefined) return denied("decision_not_sending");
  if (!["owner", "grant", "rule", "timer"].includes(authorization.by)) return denied("decision_authority_invalid");
  if (authorization.by === "timer" && (authorization.kind !== "decision" || authorization.decision !== "decline"))
    return denied("timer_decline_only");
  if (entry.method === QUESTION_METHOD) {
    if (
      authorization.kind !== "answers" ||
      authorization.by !== "owner" ||
      entry.authorizedDecision !== "answers" ||
      entry.questions === undefined ||
      !isPlainObject(authorization.answers)
    )
      return denied("question_owner_required");
    const answers: ToolRequestUserInputResponse["answers"] = Object.create(null);
    const questions = entry.questions;
    if (Object.keys(authorization.answers).length !== questions.length) return denied("question_ids_mismatch");
    for (const question of questions) {
      const values = authorization.answers[question.id];
      if (
        !Array.isArray(values) ||
        values.length === 0 ||
        values.length > 64 ||
        values.some((value) => typeof value !== "string" || value.length > 65536)
      )
        return denied("question_answer_invalid");
      if (
        question.options !== null &&
        !question.isOther &&
        values.some((value) => !question.options?.some((option) => option.label === value))
      )
        return denied("question_option_invalid");
      answers[question.id] = { answers: [...values] };
    }
    return { ok: true, value: { answers } };
  }
  if (entry.method === PERMISSION_METHOD) {
    if (
      entry.authorizedDecision === "decline" &&
      authorization.kind === "decision" &&
      authorization.decision === "decline" &&
      (authorization.by === "owner" || authorization.by === "timer")
    )
      return { ok: true, value: { permissions: {}, scope: "turn" } };
    if (
      authorization.kind !== "permissions" ||
      authorization.by !== "owner" ||
      authorization.scope !== "turn" ||
      entry.authorizedDecision !== "accept" ||
      entry.permissions === undefined ||
      entry.context.redacted
    )
      return denied("permission_owner_subset_required");
    try {
      const requested = entry.permissions,
        approved = authorization.permissions;
      if (!isPlainObject(approved) || Object.keys(approved).some((key) => key !== "network" && key !== "fileSystem"))
        return denied("permission_fields_invalid");
      const parsed = permissionProfile(
        { network: approved.network ?? null, fileSystem: approved.fileSystem ?? null },
        (value) => value,
      );
      const subset: GrantedPermissionProfile = {
        ...(parsed.network === null ? {} : { network: parsed.network }),
        ...(parsed.fileSystem === null ? {} : { fileSystem: parsed.fileSystem }),
      };
      if (!permissionSubset(requested, subset)) return denied("permission_not_subset");
      return { ok: true, value: { permissions: subset, scope: "turn" } };
    } catch {
      return denied("permission_profile_invalid");
    }
  }
  if (
    authorization.kind !== "decision" ||
    authorization.decision !== entry.authorizedDecision ||
    (authorization.decision !== "accept" && authorization.decision !== "decline")
  )
    return denied("decision_not_authorized");
  if (authorization.decision === "decline") return { ok: true, value: { decision: "decline" } };
  if (!entry.decisionsValid || !decisionAllowed(entry.availableDecisions, "accept"))
    return denied("accept_unavailable");
  if (authorization.by !== "owner" && (entry.context.redacted || entry.context.problems.length > 0))
    return denied("incomplete_context_owner_required");
  if (entry.network && !sameDestination(entry, authorization, destination))
    return denied("network_destination_mismatch");
  return { ok: true, value: { decision: "accept" } };
}

export interface DecisionPorts {
  /** Consult current C9/C13 records; never derive owner authorization from a timer or model output. */
  authorize(entry: RequestEntry, ctx: EffectContext): Promise<OpResult<DecisionAuthorization>>;
  /** Optional validated host/protocol/port evidence; absent evidence means an unknown port. */
  destination?(entry: RequestEntry): NetworkDestination | undefined;
  current: ResponsePorts["current"];
  /** Fence current authorization again and write the rendered result to this typed RPC ID. */
  write(entry: RequestEntry, ctx: EffectContext, result: DecisionResponse): Promise<ResponseReceipt>;
}
export function decisionPorts(ports: DecisionPorts): ResponsePorts {
  return {
    current: ports.current,
    write: async (entry, ctx) => {
      const authorization = await ports.authorize(structuredClone(entry), structuredClone(ctx));
      if (!authorization.ok) return { written: false };
      const rendered = decisionResponse(entry, authorization.value, ports.destination?.(structuredClone(entry)));
      if (!rendered.ok) return { written: false };
      return ports.write(entry, ctx, rendered.value);
    },
  };
}
