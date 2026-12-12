import { test, expect } from "bun:test";

import { tid } from "../authz/testing/builders.ts";
import { applyLaneRecord } from "../lanes/endpoint/apply.ts";
import { Redactor } from "../secrets/redaction.ts";
import { runRecovery } from "../store/recovery.ts";
import { active } from "./active-fixture.ts";
import { journalSink } from "./inbound.ts";
import { enqueueAgentSend } from "./outbound.ts";
import { current } from "./rows.ts";
import { registerUnknown, resolveSends, resolveUnknown } from "./unknown.ts";
import { sampleCandidate } from "./verification-fixture.ts";
import { handoff, verificationResult } from "./verification-port.ts";

test.each(["proof", "missing", "epoch", "bootstrap", "wrong id"])(
  "INV-OUTBOX-002 crashed turn %s never resent",
  async (mode) => {
    const { store, ports, registry, command, a, read } = await active();
    try {
      const hook = registerUnknown(registry, 50);
      registry.registerEffect({ type: "agent.turn", class: "once", deadlineMs: 500, onUnknown: hook });
      await store.commit(command("turn"), (ctx) => {
        const t = current(ctx, a.taskId);
        if (!t) throw new Error("missing");
        return { result: {}, effects: [enqueueAgentSend(t, "turn", { key: "fix", text: "fix" })] };
      });
      const row = store.outbox.claimable()[0];
      if (!row) throw new Error("no effect");
      const epoch = (await store.outbox.claim(row.id, "w", 500)) ?? 0;
      await store.outbox.markInFlight(row.id, epoch, "w");
      await runRecovery(store);
      const sink = journalSink(() => undefined);
      const common = { connEpoch: 1, at: { wallMs: 0, monoMs: 0 } };
      await applyLaneRecord(
        store,
        a.laneId,
        {
          ...common,
          offset: 0,
          dir: "out",
          outboxId: row.id,
          claimEpoch: mode === "epoch" ? epoch + 1 : epoch,
          line: JSON.stringify({ id: 3, method: mode === "bootstrap" ? "initialize" : "turn/start" }),
        },
        sink,
      );
      if (mode !== "missing")
        await applyLaneRecord(
          store,
          a.laneId,
          { ...common, offset: 1, dir: "in", line: JSON.stringify({ id: mode === "wrong id" ? 4 : 3, result: {} }) },
          sink,
        );
      await resolveSends(store);
      ports.time.advance(51);
      await store.settled();
      expect(store.outbox.row(row.id)).toMatchObject({ status: mode === "proof" ? "done" : "unknown", attempts: 1 });
      expect(read()?.state).toBe(mode === "proof" ? "running" : "outcome_unknown");
      if (mode !== "missing") return;
      expect(read()?.reason).toBe("lost_contact");
      const owner = (x: "done" | "review") => store.commit(command("task.resolveUnknown"), resolveUnknown(a.taskId, x));
      expect(await owner("done")).toMatchObject({ ok: false, error: { details: { reason: "done_requires_merge" } } });
      expect((await owner("review")).ok).toBe(false);
      await store.commit(command("stable"), (ctx) => {
        const t = current(ctx, a.taskId);
        if (!t) throw new Error("missing");
        return { result: {}, ...handoff(t, sampleCandidate) };
      });
      await store.commit(
        command("verification.result", "module:verification"),
        verificationResult(
          a.taskId,
          a.attemptId,
          { candidate: sampleCandidate, outcome: "pass", evidenceRef: tid("evidence", 1) },
          new Redactor(),
        ),
      );
      expect(read()?.state).toBe("outcome_unknown");
      expect((await owner("review")).ok).toBe(true);
      expect(read()?.state).toBe("awaiting_review");
    } finally {
      store.close();
    }
  },
);
