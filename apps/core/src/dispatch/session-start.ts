import { s, type AttemptId } from "@talktalk/protocol";

import type { AgentSession, EffectContext, OpResult, SessionIdentity } from "../adapters/contract.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { EffectView, Registry, OutboxHook } from "../store/registry.ts";
import type { Writes } from "../store/types.ts";
import { fence, move, matches } from "./domain/task-machine.ts";
import { current, update, type Current, type Location } from "./rows.ts";
import { pendingSetup, fenceSchema } from "./worktree.ts";

export function firstTurn({ changeId, worktreePath, baseSha }: Location) {
  return [
    "Apply OpenSpec change " + changeId + " in " + JSON.stringify(worktreePath) + " from base " + baseSha + ".",
    "Follow openspec/changes/" + changeId + "/tasks.md. Verify and tick each completed task.",
    "Use tt report progress for updates, tt ask for questions, and tt report ready when finished.",
    "Stay in this worktree. Do not push, merge or archive. Do not disclose credentials.",
  ].join("\n");
}

export function sessionReady(t: Current, connEpoch: number): Writes {
  if (t.a.state !== "queued" || t.row.fields["connEpoch"]) return {};
  const { a, place, mandate } = t;
  return {
    ...update(t, a, "rule:dispatch.ready", { connEpoch }),
    effects: [
      {
        type: "agent.start",
        subject: a.taskId,
        dedupeKey: "start:" + a.attemptId,
        serialKey: "attempt:" + a.attemptId,
        payload: {
          ...fence(a),
          laneId: a.laneId,
          connEpoch,
          instanceId: place.instanceId,
          mandateVersion: mandate.version,
          text: firstTurn(place),
        },
        preconditions: [
          { kind: "attempt.current", ref: a.taskId, expected: fence(a) },
          { kind: "mandate.version", ref: a.taskId, expected: mandate.version },
        ],
      },
    ],
  };
}

export type Sessions = {
  readonly live: Map<AttemptId, AgentSession>;
  // The C2 driver may resolve before session.started. Return only after the observed readiness event.
  readonly start: (origin: SessionIdentity, ctx: EffectContext) => Promise<OpResult<AgentSession>>;
  readonly redactor: Redactor;
};

export function sendContext(e: EffectView) {
  const proof = fenceSchema.decode(e.payload);
  const target = s
    .object({
      laneId: s.id("lane"),
      connEpoch: s.int({ min: 1 }),
      instanceId: s.id("agent"),
      mandateVersion: s.int({ min: 1 }),
    })
    .decode(e.payload);
  if (!proof.ok || !target.ok) throw new Error("Missing send identity");
  const { taskId, attemptId, generation, controlVersion } = proof.value;
  const { laneId, connEpoch, instanceId, mandateVersion } = target.value;
  const attempt = { taskId, attemptId, generation };
  const origin = { ...attempt, laneId, connEpoch, instanceId };
  const ctx: EffectContext = {
    attempt,
    laneId,
    connEpoch,
    outboxId: e.id,
    claimEpoch: e.claimEpoch,
    preconditions: { controlVersion, attemptGeneration: generation, mandateVersion },
  };
  return { origin, ctx };
}
export function registerSessionStart(registry: Registry, sessions: Sessions, onUnknown: OutboxHook) {
  registry.registerEffect({
    type: "agent.start",
    class: "once",
    deadlineMs: 60000,
    onUnknown,
    onInFlight(ctx, row) {
      const t = pendingSetup(ctx, row);
      if (!t) throw new Error("Invalid setup");
      return update(t, move(t.a, "running"), "rule:dispatch.first_turn", { turns: 1, turnPending: true });
    },
    onResult(ctx, row, result) {
      const t = row.subject && current(ctx, row.subject);
      const f = fenceSchema.decode(row.payload);
      if (!t || !f.ok || !matches(t.a, f.value) || result.kind !== "failed") return {};
      return update(t, move(t.a, "failed", "agent_start"), "rule:dispatch.agent_start", {
        failure: result.error,
        turnPending: false,
      });
    },
  });
  registry.registerExecutor("agent.start", async (e) => {
    const { origin, ctx } = sendContext(e);
    const parsed = s.object({ text: s.string({ min: 1, max: 4096 }) }).decode(e.payload);
    if (!parsed.ok || sessions.redactor.text(parsed.value.text) !== parsed.value.text)
      return { kind: "failed", error: "unsafe_prompt" };
    try {
      const result = await sessions.start(origin, ctx);
      if (!result.ok) return { kind: "failed", error: sessions.redactor.text(result.refusal.reason) };
      const session = result.value;
      sessions.live.set(origin.attemptId, session);
      const sent = await session.send({ text: parsed.value.text }, ctx);
      if (sent.ok) return { kind: "completed" };
      return sent.refusal.reason === "write_outcome_unknown"
        ? { kind: "ambiguous" }
        : { kind: "failed", error: sessions.redactor.text(sent.refusal.reason) };
    } catch {
      return { kind: "ambiguous" };
    }
  });
}
