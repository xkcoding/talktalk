import { isPlainObject } from "@talktalk/protocol";

import type { Redact } from "./content-events.ts";
import type { ServerRequest } from "./generated/ServerRequest.ts";
import type { FileUpdateChange } from "./generated/v2/FileUpdateChange.ts";
import type { NetworkApprovalContext } from "./generated/v2/NetworkApprovalContext.ts";
import type { ActionDetails, ApprovalMethod, ObservedItem, RequestContext } from "./request-state.ts";

export const APPROVAL_METHODS = [
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "item/tool/requestUserInput",
] as const satisfies readonly ServerRequest["method"][];
const DECISIONS = new Set(["accept", "decline", "cancel", "acceptForSession"]);
function amendmentChoice(value: unknown): string | undefined {
  if (!isPlainObject(value) || Object.keys(value).length !== 1) return undefined;
  const exec = value["acceptWithExecpolicyAmendment"];
  if (
    isPlainObject(exec) &&
    Object.keys(exec).length === 1 &&
    Array.isArray(exec["execpolicy_amendment"]) &&
    exec["execpolicy_amendment"].length <= 1024 &&
    exec["execpolicy_amendment"].every((part) => typeof part === "string" && part.length <= 8192)
  )
    return "acceptWithExecpolicyAmendment";
  const network = value["applyNetworkPolicyAmendment"];
  const policy = isPlainObject(network) ? network["network_policy_amendment"] : undefined;
  if (
    isPlainObject(network) &&
    Object.keys(network).length === 1 &&
    isPlainObject(policy) &&
    Object.keys(policy).length === 2 &&
    typeof policy["host"] === "string" &&
    policy["host"].length > 0 &&
    policy["host"].length <= 8192 &&
    (policy["action"] === "allow" || policy["action"] === "deny")
  )
    return "applyNetworkPolicyAmendment";
  return undefined;
}
export function decisionList(value: unknown): { availableDecisions?: readonly string[]; decisionsValid: boolean } {
  if (value === undefined || value === null) return { decisionsValid: true };
  if (!Array.isArray(value) || value.length > 64) return { decisionsValid: false, availableDecisions: [] };
  const decisions: string[] = [];
  for (const choice of value) {
    if (typeof choice === "string" && DECISIONS.has(choice)) decisions.push(choice);
    else {
      const amendment = amendmentChoice(choice);
      if (amendment === undefined) return { decisionsValid: false, availableDecisions: [] };
      decisions.push(amendment);
    }
  }
  return { decisionsValid: true, availableDecisions: decisions };
}

/** Preserve supported fields separately; the caller can see exactly which source supplied them. */
export function actionDetails(
  value: Record<string, unknown>,
  redact: Redact,
): { detail: ActionDetails; redacted: boolean } {
  let redacted = false;
  const clean = (text: string): string => {
    if (text.length > 1024 * 1024) throw new Error("action_detail_limit");
    const safe = redact(text);
    redacted ||= safe !== text;
    return safe;
  };
  const fields: { command?: string; cwd?: string; reason?: string; grantRoot?: string } = {};
  for (const key of ["command", "cwd", "reason", "grantRoot"] as const) {
    if (value[key] != null && typeof value[key] !== "string") throw new Error("action_field_invalid");
    if (typeof value[key] === "string") fields[key] = clean(value[key]);
  }
  const changes: FileUpdateChange[] = [];
  if (Array.isArray(value["changes"])) {
    if (value["changes"].length > 1024) throw new Error("action_change_limit");
    for (const change of value["changes"]) {
      if (
        !isPlainObject(change) ||
        typeof change["path"] !== "string" ||
        typeof change["diff"] !== "string" ||
        !isPlainObject(change["kind"])
      )
        throw new Error("action_change_invalid");
      const type = change["kind"]["type"];
      if (type === "add" || type === "delete")
        changes.push({ path: clean(change["path"]), diff: clean(change["diff"]), kind: { type } });
      else if (
        type === "update" &&
        (change["kind"]["move_path"] === null || typeof change["kind"]["move_path"] === "string")
      ) {
        const move = change["kind"]["move_path"];
        changes.push({
          path: clean(change["path"]),
          diff: clean(change["diff"]),
          kind: { type, move_path: move === null ? null : clean(move) },
        });
      } else throw new Error("action_change_invalid");
    }
  }
  const network = value["networkApprovalContext"];
  const protocol = isPlainObject(network) ? network["protocol"] : undefined;
  const net: NetworkApprovalContext | undefined =
    isPlainObject(network) &&
    typeof network["host"] === "string" &&
    network["host"].length > 0 &&
    (protocol === "http" || protocol === "https" || protocol === "socks5Tcp" || protocol === "socks5Udp")
      ? { host: clean(network["host"]), protocol }
      : undefined;
  return {
    redacted,
    detail: {
      ...fields,
      ...(Array.isArray(value["changes"]) ? { changes } : {}),
      ...(net === undefined ? {} : { network: net }),
    },
  };
}

export function requestContext(
  method: ApprovalMethod,
  params: Record<string, unknown>,
  item: ObservedItem | undefined,
  redact: Redact,
): RequestContext {
  const request = actionDetails(params, redact);
  const problems: string[] = [];
  if (method === "item/permissions/requestApproval" || method === "item/tool/requestUserInput")
    return {
      request: request.detail,
      problems: request.redacted ? ["context_redacted"] : [],
      redacted: request.redacted,
    };
  if (params["additionalPermissions"] != null) problems.push("additional_permissions_owner_required");
  const expected = method === "item/commandExecution/requestApproval" ? "commandExecution" : "fileChange";
  if (item === undefined) problems.push("item_missing");
  else if (item.kind !== expected) problems.push("item_kind_conflict");
  for (const key of ["command", "cwd"] as const) {
    const own = request.detail[key],
      observed = item?.detail[key];
    if (own !== undefined && observed !== undefined && own !== observed) problems.push(`${key}_conflict`);
    if (expected === "commandExecution" && !own?.trim() && !observed?.trim()) problems.push(`${key}_missing`);
  }
  if (expected === "fileChange" && !request.detail.changes?.length && !item?.detail.changes?.length)
    problems.push("changes_missing");
  if (params["networkApprovalContext"] != null && request.detail.network === undefined)
    problems.push("network_context_missing");
  const redacted = request.redacted || item?.redacted === true;
  if (redacted) problems.push("context_redacted");
  return { request: request.detail, ...(item === undefined ? {} : { item: item.detail }), problems, redacted };
}
