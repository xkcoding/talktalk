import { expect, spyOn, test } from "bun:test";

import type { FailureCode } from "../store/errors.ts";
import { runRecovery } from "../store/recovery.ts";
import { active } from "./active-fixture.ts";
import { enqueueAgentSend } from "./outbound.ts";
import { registerRecovery } from "./recovery.ts";
import { current } from "./rows.ts";
import { registerUnknown } from "./unknown.ts";

// effect.fact distinguishes an inconclusive resolver or an already resolved
// effect from a missing resolver and the writer's command/application refusals.
const outcomes: [FailureCode, "continue" | "defer" | "stop"][] = [
  ["conflict", "continue"],
  ["invalid_transition", "continue"],
  ["not_found", "defer"],
  ["invalid_args", "defer"],
  ["command_id_conflict", "defer"],
  ["secret_in_payload", "defer"],
  ["handler_failed", "defer"],
  ["observer_failed", "defer"],
  ["missing_decider", "defer"],
  ["stale_version", "defer"],
  ["unknown_entity", "defer"],
  ["store_busy", "stop"],
  ["store_unavailable", "stop"],
];

test.each(outcomes)("INV-OUTBOX-002 INV-DISPATCH-007 presentFact %s during recovery", async (code, expected) => {
  const { store, registry, command, a, read } = await active();
  try {
    const onUnknown = registerUnknown(registry, 120000);
    registry.registerEffect({ type: "agent.turn", class: "once", deadlineMs: 500, onUnknown });
    await store.commit(command("turn"), (ctx) => {
      const t = current(ctx, a.taskId);
      if (!t) throw new Error("missing attempt");
      return { result: {}, effects: [enqueueAgentSend(t, "turn", { key: "fix", text: "fix" })] };
    });
    const row = store.outbox.claimable()[0];
    if (!row) throw new Error("missing turn");
    const epoch = await store.outbox.claim(row.id, "worker", 500);
    await store.outbox.markInFlight(row.id, epoch ?? 0, "worker");
    const fact = spyOn(store, "presentFact").mockResolvedValue({
      ok: false,
      error: { code, message: "refused" },
      duplicate: false,
    });
    registerRecovery(store, {
      restore: () => true,
      attach: async () => {},
      replay: async () => {},
      probe: async (laneId) => ({
        state: "live",
        status: {
          type: "lane.status",
          laneId,
          agentPid: 2,
          connEpoch: 1,
          journalHead: 1,
          agentRunning: true,
          journalAvailable: true,
          nonce: 0,
        },
      }),
    });
    let later = false;
    registry.registerRecoveryHook("later", 30, async () => {
      later = true;
    });
    const result = await runRecovery(store).catch((error: unknown) => error);
    expect(fact).toHaveBeenCalledTimes(1);
    expect(later).toBe(expected !== "stop");
    if (expected === "stop") expect(result).toMatchObject({ code });
    if (expected === "defer") {
      expect(read()).toMatchObject({
        state: "blocked",
        fields: { reconnectPending: true, reconnectReason: "resolve_" + code },
      });
    } else expect(read()?.state).toBe("running");
    expect(store.outbox.row(row.id)?.status).toBe("unknown");
  } finally {
    store.close();
  }
});
