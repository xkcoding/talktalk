import { dedupeKey, isRiskId, RISKS, type RequestKey } from "@talktalk/protocol";

import type { SessionIdentity } from "../../../adapters/contract.ts";
import { raiseItem } from "../../../attention/dedupe.ts";
import { createItem } from "../../../attention/item.ts";
import { jsonFields } from "../../../attention/records.ts";
import { decodeAction } from "../../../authz/action.ts";
import type { Decision } from "../../../authz/pipeline/decide.ts";
import type { Redactor } from "../../../secrets/redaction.ts";
import { isRecord } from "../../../store/record.ts";
import type { Registry } from "../../../store/registry.ts";
import { entityTableSql } from "../../../store/schema.ts";
import type { AuditEntry, JsonObject, ReadContext, RecordOp, StateRow, Writes } from "../../../store/types.ts";

export function registerApprovals(registry: Registry) {
  registry.registerMigrations("approval", [{ version: 1, sql: entityTableSql("approvals") }]);
  registry.registerEntity({ entity: "approval", table: "approvals", topic: "approvals" });
}
const asText = (value: unknown) => (typeof value === "string" ? value : "");
function details(fields: JsonObject) {
  const action = decodeAction(fields["normalized"]);
  const item = fields["item"],
    request = fields["request"],
    initial = fields["action"];
  const raw = { ...(isRecord(item) ? item : {}), ...(isRecord(request) ? request : {}) };
  const diffs = Array.isArray(raw["changes"])
    ? raw["changes"].map((c: unknown) => {
        if (!isRecord(c) || typeof c["diff"] !== "string") return "";
        const lines = c["diff"].split("\n");
        return (
          String(c["path"]) +
          " +" +
          lines.filter((s) => /^\+(?!\+\+)/.test(s)).length +
          " -" +
          lines.filter((s) => /^-(?!--)/.test(s)).length
        );
      })
    : [];
  const net = action?.network;
  const text = [
    action?.argv.length ? JSON.stringify(action.argv) : raw["command"],
    action?.cwd ?? raw["cwd"],
    ...diffs,
    fields["permissions"] ? JSON.stringify(fields["permissions"]) : undefined,
    net ? net.protocol + "://" + net.host + ":" + net.port : undefined,
  ]
    .filter((s): s is string => typeof s === "string" && s.length > 0)
    .join(" · ");
  const unknown = isRecord(raw["network"]) && !net ? JSON.stringify(raw["network"]) + "（端口未知）" : "";
  const summary =
    (unknown ? [text, unknown].join(" · ") : text) ||
    asText((isRecord(initial) ? initial["summary"] : undefined) ?? raw["detail"] ?? fields["method"]);
  return {
    summary,
    kind: action?.kind ?? (isRecord(initial) ? initial["kind"] : "exec"),
    argv: action?.argv,
    cwd: action?.cwd,
    paths: action?.paths,
    ...net,
    contentDigest: action?.contentDigest ?? undefined,
  };
}
export function escalate(
  ctx: ReadContext,
  task: StateRow,
  o: SessionIdentity,
  key: RequestKey,
  record: Extract<RecordOp, { op: "insert" | "update" }>,
  decision: Decision,
  audit: AuditEntry,
  redactor: Redactor,
): Writes {
  const fields = record.fields ?? {},
    available = fields["availableDecisions"];
  const offers = (decision.outcome === "owner" ? decision.options : ["deny"]).filter(
    (opt) => !Array.isArray(available) || available.includes(opt === "deny" ? "decline" : "accept"),
  );
  const id = ctx.newId("approval"),
    action = details(fields);
  const grantPreview = offers.includes("allow_for_task") ? decision.grantPreview?.text : undefined;
  const reasons = decision.reasons.map((reason) => ({
    reason,
    tier: isRiskId(reason) ? RISKS[reason].tier : decision.tier,
  }));
  const ttl = fields["automaticFailure"] ? undefined : task.fields["approvalTtlMs"];
  const deadline = typeof ttl === "number" && Number.isSafeInteger(ttl) && ttl > 0 ? ctx.nowMs + ttl : undefined;
  const agent = asText(task.fields["agent"]) || o.instanceId,
    changeId = asText(task.fields["changeId"]) || task.id;
  const explanation =
    offers.length === 0
      ? "对方未提供可用选项，请打开工作区。"
      : offers.length === 1 && offers[0] === "deny"
        ? "对方仅支持拒绝。"
        : "";
  const request = fields["request"];
  const releaseWarning =
    offers.includes("allow_once") && (action.host || (isRecord(request) && request["network"]))
      ? "仅允许一次也可能放行同一目标的其他请求。"
      : "";
  const warning = fields["automaticFailure"]
    ? fields["decision"] === "accept"
      ? "自动允许未确认，拒绝无法撤回已送达的允许。"
      : "自动拒绝未确认，请核实后决定。"
    : "";
  const text = [warning, releaseWarning, action.summary, explanation].filter(Boolean).join(" · ").slice(0, 4000);
  const proposed = createItem({
    id: ctx.newId("attention"),
    kind: "approval",
    tier: decision.tier,
    since: ctx.at,
    subject: { entity: "approval", id },
    origin: { ...o, requestKey: key },
    dedupeKey: dedupeKey.approval(key),
    context: { agent, lane: o.laneId, changeId, text },
  });
  const { item, writes } = raiseItem(
    ctx,
    { ...proposed, options: proposed.options.filter((opt) => offers.some((offer) => offer === opt.id)) },
    redactor,
  );
  const decider = decision.ruleIds.length ? "rule:" + decision.ruleIds.join(",") : audit.decider;
  return {
    records: [{ ...record, fields: { ...fields, approvalId: id } }, ...(writes.records ?? [])],
    changes: [
      {
        op: "insert",
        entity: "approval",
        id,
        state: "pending",
        decider,
        fields: jsonFields({
          ...o,
          agent,
          changeId,
          action,
          automaticFailure: fields["automaticFailure"],
          auditAction: fields["normalized"] ?? action,
          requestKey: key,
          attentionId: item.id,
          risks: decision.reasons.filter(isRiskId),
          flags: decision.reasons.filter((r) => r === "interpreter"),
          tier: decision.tier,
          reasons,
          offers,
          grantPreview,
          deadline,
          mandateVersion: decision.mandateVersion,
        }),
        refs: { action: fields["normalized"] ?? jsonFields(action), requestKey: key },
      },
      ...(task.state === "running"
        ? [
            {
              op: "update" as const,
              entity: "task" as const,
              id: task.id,
              expectedVersion: task.version,
              state: "waiting_approval",
              fields: { requestKey: key },
              decider,
            },
          ]
        : []),
    ],
    audit: [{ ...audit, to: "owner", decider }],
    timers: deadline === undefined ? [] : [{ op: "arm", kind: "approval.expiry", id, subject: id, dueAt: deadline }],
  };
}
