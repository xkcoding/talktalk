import { createHash } from "node:crypto";
import { join } from "node:path";

import {
  decodeTtCall,
  encodeUlid,
  errorFrom,
  s,
  isIdOf,
  type LaneId,
  type ProtocolError,
  type DecodedTtCall,
  type CallId,
} from "@talktalk/protocol";

import type { AgentEvent, AttemptRef } from "../adapters/contract.ts";
import type { LaneRecordSink } from "../lanes/endpoint/apply.ts";
import type { TtHandler } from "../lanes/endpoint/endpoint.ts";
import { laneDir } from "../lanes/records.ts";
import { toWireError } from "../store/errors.ts";
import type { Store } from "../store/store.ts";
import type { HandlerContext, Writes, JsonObject } from "../store/types.ts";
import { ended, move, type Attempt } from "./domain/task-machine.ts";
import { journalFacts } from "./journal-facts.ts";
import { trigger } from "./quiescence.ts";
import { awaitingAttachment, current, resumeReconnect, update, type Current } from "./rows.ts";

export function checkInbound(a: Attempt, lane: LaneId, ref: AttemptRef) {
  if (a.taskId !== ref.taskId) return "lane_mismatch";
  if (a.generation !== ref.generation || a.attemptId !== ref.attemptId || ended(a.state)) return "stale_generation";
  return a.laneId === lane ? undefined : "lane_mismatch";
}
function bound(ctx: HandlerContext, lane: LaneId) {
  const id = ctx.record("dispatch.binding", lane)?.fields["taskId"];
  return isIdOf("task", id) ? current(ctx, id) : undefined;
}
function refusal(laneId: LaneId, error: ProtocolError, ref?: AttemptRef) {
  const refs = ref ? { laneId, taskId: ref.taskId, attemptId: ref.attemptId, generation: ref.generation } : { laneId };
  return {
    reject: error,
    record: { audit: [{ entity: "lane", id: laneId, decider: "rule:dispatch.inbound", reason: error.code, refs }] },
  };
}
export type InboundHooks = {
  event?: (ctx: HandlerContext, t: Current, event: AgentEvent) => Writes | undefined;
  ask?: (
    ctx: HandlerContext,
    t: Current,
    id: CallId,
    args: Extract<DecodedTtCall, { op: "ask" }>["args"],
  ) => Writes | undefined;
};

function eventWrites(t: Current, event: AgentEvent): Writes {
  const { row } = t;
  const patch = (fields: JsonObject) =>
    awaitingAttachment(t)
      ? update(t, t.a, "rule:dispatch.event", fields)
      : update(t, resumeReconnect(t), "rule:dispatch.event", { ...fields, reconnectPending: undefined });
  switch (event.type) {
    case "turn.started":
      return patch({ turnId: event.turnId, turnPending: false, turnComplete: false, ready: false });
    case "turn.completed":
      return row.fields["turnId"] === event.turnId
        ? { ...patch({ turnComplete: true, ready: true }), ...trigger(t, event.turnId) }
        : {};
    case "item.started":
    case "item.completed": {
      const items = row.fields["openItems"];
      const open = new Set<string>(Array.isArray(items) ? items.filter((i) => typeof i === "string") : []);
      const key = JSON.stringify([event.turnId, event.itemId]);
      if (event.type === "item.started") open.add(key);
      else open.delete(key);
      return patch({ openItems: [...open] });
    }
    case "message.completed":
      return patch({ lastMessage: event.text });
    case "process.exited":
      return patch({ sessionEnded: true });
    default:
      return {};
  }
}

// C7 keys receipts by lane/offset. The watermark also protects direct catch-up after restart.
export function journalSink(
  decode: (lane: LaneId, line: string, offset: number) => AgentEvent | undefined,
  hooks: InboundHooks = {},
): LaneRecordSink {
  return (ctx, lane, record) => {
    const previous = ctx.record("dispatch.offset", lane);
    const last = previous?.fields["offset"] ?? -1;
    if (typeof last !== "number") throw new Error("Invalid journal cursor");
    if (record.offset <= last) return {};
    const t = bound(ctx, lane);
    const event = record.dir === "in" ? decode(lane, record.line, record.offset) : undefined;
    const fault = !t ? "lane_mismatch" : checkInbound(t.a, lane, event?.origin ?? t.a);
    if (!t || fault)
      return refusal(lane, errorFrom(fault ?? "lane_mismatch", "Inbound mismatch"), event?.origin).record;
    if (
      event &&
      (event.origin.laneId !== lane ||
        event.source.laneId !== lane ||
        event.origin.instanceId !== t.place.instanceId ||
        event.origin.connEpoch !== record.connEpoch ||
        event.source.connEpoch !== record.connEpoch ||
        event.source.kind !== "journal" ||
        event.source.journalOffset !== record.offset ||
        t.row.fields["connEpoch"] !== record.connEpoch)
    )
      return refusal(lane, errorFrom("lane_mismatch", "Journal origin mismatch"), event.origin).record;
    const writes = event && !event.historical ? (hooks.event?.(ctx, t, event) ?? eventWrites(t, event)) : {};
    const cursor = {
      kind: "dispatch.offset",
      id: lane,
      fields: { offset: record.offset, ...journalFacts(ctx, lane, record) },
      decider: "rule:dispatch.journal",
    };
    return {
      ...writes,
      records: [
        ...(writes.records ?? []),
        previous ? { ...cursor, op: "update", expectedVersion: previous.version } : { ...cursor, op: "insert" },
      ],
    };
  };
}

const snapshot = s.object({
  snapshot: s.object({
    file: s.string({ min: 1, max: 4096 }),
    sha256: s.string({ max: 64, pattern: /^[a-f0-9]{64}$/ }),
    bytes: s.int({ min: 0 }),
  }),
});
export function ttHandler(store: Store, controlDir: string, hooks: InboundHooks = {}): TtHandler {
  return async (lane, call) => {
    const digest = createHash("sha256")
      .update(JSON.stringify([lane, call.callId]))
      .digest();
    const commandId = `cmd_${encodeUlid(digest.readUIntBE(0, 6), digest.subarray(6, 16))}` as const;
    const outcome = await store.commitInternal<JsonObject>(
      {
        commandId,
        name: "dispatch.tt",
        actor: "module:lanes",
        args: { lane, hash: createHash("sha256").update(JSON.stringify(call)).digest("hex") },
      },
      (ctx) => {
        const t = bound(ctx, lane);
        const code = t ? checkInbound(t.a, lane, call) : "lane_mismatch";
        if (!t || code) return refusal(lane, errorFrom(code ?? "lane_mismatch", "Lane binding mismatch"), call);
        const parsed = decodeTtCall(call.op, call.args);
        if (!parsed.ok) return refusal(lane, parsed.error, call);
        const input = parsed.call;
        if (input.op === "ask") {
          const writes = hooks.ask?.(ctx, t, call.callId, input.args);
          if (!writes) return refusal(lane, errorFrom("unavailable", "No owner relay"), call);
          return { ...writes, result: { deferred: true } };
        }
        if (input.op === "artifact.add") {
          // C7 has already copied a contained, single-link file. Never reopen an agent path.
          const snap = snapshot.decode(call.args);
          if (
            !snap.ok ||
            snap.value.snapshot.file !== join(laneDir(controlDir, lane), "artifacts", snap.value.snapshot.sha256)
          )
            return refusal(
              lane,
              errorFrom("invalid_args", "Invalid artifact snapshot", { details: { reason: "path_outside_worktree" } }),
              call,
            );
          const artifactId = ctx.newId("artifact");
          return {
            result: { artifactId },
            audit: [
              {
                entity: "artifact",
                id: artifactId,
                decider: "rule:dispatch.artifact",
                refs: { lane, ...snap.value.snapshot },
              },
            ],
          };
        }
        const { kind, summary } = input.args;
        const held = awaitingAttachment(t);
        const next = held
          ? t.a
          : kind === "blocked"
            ? t.a.state === "running"
              ? move(t.a, "blocked", "owner_input")
              : t.a
            : resumeReconnect(t);
        const turn = t.row.fields["turnId"];
        const patch = kind === "ready" ? { ready: true } : kind === "blocked" ? { blockedReport: call.callId } : {};
        return {
          result: { applied: true },
          ...update(t, next, "rule:dispatch.report", {
            ...patch,
            ...(held ? {} : { reconnectPending: undefined }),
            lastProgress: summary,
          }),
          ...(kind === "ready" && typeof turn === "string" && !t.row.fields["turnPending"] ? trigger(t, turn) : {}),
        };
      },
    );
    if (!outcome.ok) return { ok: false, error: toWireError(outcome.error) };
    return outcome.value["deferred"] ? "deferred" : { ok: true, value: outcome.value };
  };
}
