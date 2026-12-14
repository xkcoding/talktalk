import { test, expect } from "bun:test";

import { encodeRequestKey } from "@talktalk/protocol";

import { startRun } from "../../../../packages/testkit/src/agents/scenarios.ts";
import { script, emit, expectInterrupt } from "../../../../packages/testkit/src/agents/script.ts";
import { Redactor } from "../secrets/redaction.ts";
import { runRecovery } from "../store/recovery.ts";
import { OutboxWorker } from "../store/worker.ts";
import { active } from "./active-fixture.ts";
import { cancel, registerStop } from "./cancel.ts";
import { enqueueAgentSend, registerOutbound } from "./outbound.ts";
import { current, update } from "./rows.ts";

test.each(["pending", "claimed", "in_flight"])("INV-DISPATCH-003 cancel with %s send", async (phase) => {
  const { store, a, origin, command, registry, ports, read } = await active();
  try {
    const run = await startRun(
      "in-process",
      script("cancel", [
        emit("session/started", { sessionId: "s" }),
        emit("turn/started", { threadId: "th", turnId: "t1" }),
        expectInterrupt(1, "t1"),
      ]),
      { identity: origin },
    );
    await run.log.until("turn.started");
    const stopped: string[] = [];
    registerStop(registry, async (lane) => {
      expect(run.writes.writes).toHaveLength(1);
      stopped.push(lane);
    });
    registerOutbound(
      registry,
      {
        live: new Map([[a.attemptId, run.session]]),
        start: async () => ({ ok: true, value: run.session }),
        redactor: new Redactor(),
      },
      { deliver: async () => "no_waiter" },
      { unknown: () => ({}), result: () => ({}) },
    );
    const key = encodeRequestKey(a.laneId, 1, 2);
    await store.commit(command("queue"), (ctx) => {
      const t = current(ctx, a.taskId);
      if (!t) throw new Error("missing");
      return {
        result: {},
        ...update(t, a, "fixture", { requests: [{ key }] }),
        effects: [
          phase === "in_flight"
            ? enqueueAgentSend(t, "turn", { key, text: "fix" })
            : enqueueAgentSend(t, "answer", { key, answer: { kind: "decision", decision: "accept", requestKey: key } }),
        ],
      };
    });
    const row = store.outbox.claimable()[0];
    if (!row) throw new Error("missing effect");
    if (phase !== "pending") {
      const epoch = await store.outbox.claim(row.id, "w", 100);
      if (phase === "in_flight")
        expect(await store.outbox.markInFlight(row.id, epoch ?? 0, "w")).toMatchObject({ ok: true });
    }
    expect(await store.commit(command("task.cancel"), cancel(a.taskId))).toMatchObject({ ok: true });
    expect(read()?.state).toBe("cancelled");
    expect(await store.commit(command("task.cancel"), cancel(a.taskId))).toMatchObject({
      ok: false,
      error: { details: { reason: "not_cancellable" } },
    });
    if (phase === "in_flight") {
      expect(store.outbox.claimable()).toHaveLength(0);
      ports.time.advance(61000);
      await runRecovery(store);
    } else expect(store.outbox.row(row.id)?.status).toBe("superseded");
    const worker = new OutboxWorker(store, { id: "w2" });
    worker.start();
    await worker.idle();
    worker.stop();
    expect(worker.failures).toEqual([]);
    expect(stopped).toEqual([a.laneId]);
    expect(JSON.stringify(run.writes.writes)).toContain("turn/interrupt");
  } finally {
    store.close();
  }
});
