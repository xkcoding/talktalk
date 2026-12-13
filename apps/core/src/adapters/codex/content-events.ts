import { isPlainObject } from "@talktalk/protocol";

import type { AgentEvent, EventOf, ItemStatus } from "../contract.ts";
import type { ThreadItem } from "./generated/v2/ThreadItem.ts";
import type { TokenUsageBreakdown } from "./generated/v2/TokenUsageBreakdown.ts";

export const TURN_NOTIFICATIONS = new Set([
  "turn/started",
  "turn/completed",
  "item/started",
  "item/completed",
  "item/agentMessage/delta",
  "turn/plan/updated",
  "thread/tokenUsage/updated",
]);
export type EventBody = AgentEvent extends infer E
  ? E extends AgentEvent
    ? Omit<E, "origin" | "observedAt" | "source" | "historical" | "vendor">
    : never
  : never;
export const wireId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 1024;
export type Redact = ((text: string) => string) & {
  readonly stream?: () => import("./message-redaction.ts").TextRedactionStream;
};

const COUNTERS: Readonly<Record<keyof EventOf<"usage">["counters"], keyof TokenUsageBreakdown>> = {
  inputTokens: "inputTokens",
  cachedInputTokens: "cachedInputTokens",
  outputTokens: "outputTokens",
  reasoningTokens: "reasoningOutputTokens",
  totalTokens: "totalTokens",
};
const COUNTER_NAMES = ["inputTokens", "cachedInputTokens", "outputTokens", "reasoningTokens", "totalTokens"] as const;
const STATUSES: Readonly<Record<string, ItemStatus>> = {
  completed: "completed",
  failed: "failed",
  declined: "declined",
  interrupted: "interrupted",
};
const FINISH_WITHOUT_STATUS: readonly ThreadItem["type"][] = [
  "userMessage",
  "agentMessage",
  "plan",
  "reasoning",
  "functionCallOutput",
  "webSearch",
  "imageView",
  "enteredReviewMode",
  "exitedReviewMode",
  "contextCompaction",
];

/** Project only documented content fields; no raw command output, errors or arbitrary metadata. */
export function contentEvents(
  method: string,
  params: Record<string, unknown>,
  redact: Redact,
): EventBody[] | undefined {
  const turnId = params["turnId"];
  if (!wireId(turnId)) return undefined;
  const itemId = params["itemId"];
  if (method === "item/agentMessage/delta") {
    if (!wireId(itemId) || typeof params["delta"] !== "string") return undefined;
    return [{ type: "message.delta", messageId: itemId, itemId, turnId, delta: redact(params["delta"]) }];
  }
  if (method === "turn/plan/updated") {
    const plan = params["plan"];
    if (!Array.isArray(plan) || plan.length > 1024) return undefined;
    const steps: { step: string; status: string }[] = [];
    for (const step of plan) {
      if (
        !isPlainObject(step) ||
        typeof step["step"] !== "string" ||
        !["pending", "inProgress", "completed"].includes(String(step["status"]))
      )
        return undefined;
      steps.push({ step: redact(step["step"]), status: String(step["status"]) });
    }
    return [{ type: "plan.updated", turnId, steps }];
  }
  if (method === "thread/tokenUsage/updated") {
    const usage = params["tokenUsage"];
    if (!isPlainObject(usage) || !isPlainObject(usage["last"]) || !wireId(params["threadId"])) return undefined;
    const counters: EventOf<"usage">["counters"] = {};
    for (const key of COUNTER_NAMES) {
      const value = usage["last"][COUNTERS[key]];
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return undefined;
      counters[key] = value;
    }
    return [{ type: "usage", threadId: params["threadId"], turnId, counters }];
  }
  return [];
}

export function completedItem(item: Record<string, unknown>, turnId: string, redact: Redact): EventBody[] | undefined {
  if (!wireId(item["id"]) || typeof item["type"] !== "string") return undefined;
  const kind = item["type"];
  const reported = item["status"];
  const vendorStatus =
    typeof reported === "string" && Object.hasOwn(STATUSES, reported)
      ? reported
      : reported === undefined && FINISH_WITHOUT_STATUS.some((known) => known === kind)
        ? "completed"
        : "unknown";
  const status = STATUSES[vendorStatus] ?? "unknown";
  const events: EventBody[] = [{ type: "item.completed", turnId, itemId: item["id"], status, vendorStatus }];
  if (kind === "agentMessage") {
    if (typeof item["text"] !== "string") return undefined;
    events.push({
      type: "message.completed",
      turnId,
      messageId: item["id"],
      itemId: item["id"],
      text: redact(item["text"]),
    });
  }
  return events;
}
