import { errorFrom, isIdOf } from "@talktalk/protocol";

import { StoreError } from "../store/errors.ts";
import type { Registry, OutboxHook } from "../store/registry.ts";
import type { Store } from "../store/store.ts";
import type { Handler, JsonObject, Writes } from "../store/types.ts";
import { refuseMarkDone } from "./domain/done-guard.ts";
import { denied } from "./domain/owner-commands.ts";
import { move, matches } from "./domain/task-machine.ts";
import { conflict } from "./gate.ts";
import { confirmed } from "./journal-facts.ts";
import { trigger } from "./quiescence.ts";
import { passing } from "./review-actions.ts";
import { current, update, type Current } from "./rows.ts";
import { fenceSchema } from "./worktree.ts";

const kind = "dispatch.resolve";
export function lostContact(t: Current, hostLost: boolean): Writes {
  const next = move(t.a, "outcome_unknown", hostLost ? "lane_host_lost" : "lost_contact");
  return {
    ...update(t, next, "rule:dispatch.lost", {
      collectEvidence: true,
      sessionEnded: true,
      requests: [],
      reviewItemsOpen: 0,
      sample: undefined,
    }),
    ...trigger({ ...t, a: next }, ""),
  };
}
export function registerUnknown(registry: Registry, windowMs = 30000): OutboxHook {
  for (const type of ["agent.start", "agent.turn"])
    registry.registerResolver(type, (ctx, row) => {
      const ref = confirmed(ctx, row);
      return ref ? { confirmed: true, outcome: "done", ref } : { confirmed: false };
    });
  registry.registerTimerHandler(kind, (ctx, timer) => {
    if (!isIdOf("effect", timer.subject)) return {};
    const row = ctx.outbox(timer.subject);
    if (!row || row.status !== "unknown" || !row.subject || confirmed(ctx, row)) return {};
    const t = current(ctx, row.subject),
      proof = fenceSchema.decode(row.payload);
    if (!t || !proof.ok || !matches(t.a, proof.value)) return {};
    return lostContact(t, !!t.row.fields["hostLost"]);
  });
  return (ctx, row) => {
    if (!["agent.start", "agent.turn", "agent.answer"].includes(row.type) || !row.subject) return {};
    const t = current(ctx, row.subject),
      proof = fenceSchema.decode(row.payload);
    if (!t || !proof.ok || !matches(t.a, proof.value)) return {};
    return {
      timers: [{ op: "arm", kind, id: kind + ":" + row.id, subject: row.id, dueAt: ctx.nowMs + windowMs }],
      audit: [
        {
          entity: "task",
          id: t.a.taskId,
          decider: "rule:dispatch.resolve",
          reason: "awaiting_resolution",
          refs: { outboxId: row.id },
        },
      ],
    };
  };
}
export async function resolveSends(store: Store, attemptId?: string) {
  for (const row of store.outbox.rows()) {
    if (attemptId && row.serialKey !== "attempt:" + attemptId) continue;
    if (row.status !== "unknown" || !["agent.start", "agent.turn"].includes(row.type)) continue;
    const r = await store.presentFact(store.ports.ids.id("cmd"), "module:dispatch", row.id, { source: "journal" });
    if (!r.ok && r.error.code !== "conflict" && r.error.code !== "invalid_transition")
      throw new StoreError(r.error.code, r.error.code);
  }
}
export function resolveUnknown(id: string, resolution: "review" | "failed" | "done"): Handler<JsonObject> {
  return (ctx) => {
    if (ctx.command.actor !== "owner") return denied();
    const t = current(ctx, id);
    if (!t || t.a.state !== "outcome_unknown") return { reject: errorFrom("invalid_transition", "Not unknown") };
    if (resolution === "done") return { reject: refuseMarkDone() };
    if (resolution === "review") {
      const duplicate = conflict(ctx.list("task"), t.row.fields["repoId"], t.place.changeId, id);
      if (duplicate) return duplicate;
    }
    if (resolution === "review" && !passing(t))
      return { reject: errorFrom("precondition_failed", "No passing evidence") };
    const next = resolution === "review" ? move(t.a, "awaiting_review") : move(t.a, "failed", "agent_exit");
    return { result: {}, ...update(t, next, "owner", { collectEvidence: false }) };
  };
}
