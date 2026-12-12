import { startRun } from "../../../../packages/testkit/src/agents/scenarios.ts";
import { script, emit, expectTurnStart } from "../../../../packages/testkit/src/agents/script.ts";
import { AT, tid } from "../authz/testing/builders.ts";
import { seededRandom } from "../kernel/fakes.ts";
import { forEachSeed, seeds } from "../kernel/interleave.ts";
import { applyLaneRecord } from "../lanes/endpoint/apply.ts";
import type { JournalRecord } from "../lanes/journal/record.ts";
import { Redactor } from "../secrets/redaction.ts";
import { runRecovery } from "../store/recovery.ts";
import { Store } from "../store/store.ts";
import { OutboxWorker } from "../store/worker.ts";
import { registerStop } from "./cancel.ts";
import { fixture } from "./fixture.ts";
import { journalSink } from "./inbound.ts";
import { current, decodeTask } from "./rows.ts";
import { registerSessionStart, firstTurn, sessionReady } from "./session-start.ts";
import { registerUnknown, resolveSends } from "./unknown.ts";
import { sampleCandidate } from "./verification-fixture.ts";
import { handoff, verificationResult } from "./verification-port.ts";
import { registerFence } from "./worktree.ts";

export async function durability() {
  const counts = { repeated: 0, skipped: 0, duplicates: 0, stopped: 0 };
  const runs = await forEachSeed(seeds(1000), async (seed) => {
    const random = seededRandom(seed);
    const hooks = { volatileForTests: true };
    const f = await fixture(hooks, registerFence);
    const { ports, path, registry, command } = f;
    let db = f.store;
    try {
      await f.start();
      const task = decodeTask(db.snapshot(["tasks"]).rows[0]);
      if (!task) throw new Error("No task");
      const { a, place } = task;
      const origin = {
        attemptId: a.attemptId,
        generation: a.generation,
        taskId: a.taskId,
        laneId: a.laneId,
        connEpoch: 1,
        instanceId: place.instanceId,
      };
      const run = await startRun(
        "in-process",
        script("restart", [emit("session/started", { sessionId: "s" }), expectTurnStart(1, firstTurn(place))]),
        { identity: origin },
      );
      await run.log.until("session.started");
      const redactor = new Redactor();
      registerStop(registry, async () => {
        counts.stopped++;
      });
      registerSessionStart(
        registry,
        { redactor, live: new Map(), start: async () => ({ ok: true, value: run.session }) },
        registerUnknown(registry),
      );
      await db.commit(command("ready"), (ctx) => {
        const t = current(ctx, a.taskId);
        if (!t) throw new Error("No attempt");
        return {
          result: {},
          ...sessionReady(t, 1),
          supersede: [{ serialKey: "attempt:" + a.attemptId, reason: "mock_setup", decider: "fixture" }],
        };
      });
      const row = db.outbox.claimable()[0];
      if (!row) throw new Error("No send");
      const epoch = (await db.outbox.claim(row.id, "w", 1000)) ?? 0;
      const gate = await db.outbox.markInFlight(row.id, epoch, "w");
      if (!gate.ok) throw new Error("Gate failed");
      const executor = registry.executor(row.type);
      if (!executor) throw new Error("Missing start executor");
      const result = await executor({ ...row, claimEpoch: epoch, attempt: 1 });
      if (result.kind !== "completed") throw new Error("Fake write failed");
      const line = run.writes.writes[0]?.line;
      if (!line) throw new Error("Send lost");
      const length = 4 + Math.floor(random.next() * 5);
      const journal = Array.from({ length }, (_, offset): JournalRecord => {
        const common = { offset, at: { wallMs: offset, monoMs: offset }, connEpoch: 1 };
        return offset === 0
          ? { ...common, dir: "out", line, claimEpoch: epoch, outboxId: row.id }
          : { ...common, dir: "in", line: offset === 1 ? '{"id":1,"result":{}}' : "event-" + offset };
      });
      const sink = journalSink((laneId, text, journalOffset) => {
        const base = {
          origin,
          observedAt: AT,
          turnId: "t",
          source: { kind: "journal" as const, laneId, connEpoch: 1, journalOffset },
        };
        if (journalOffset === 1) return undefined;
        if (journalOffset === 2) return { ...base, type: "turn.started" };
        if (journalOffset === length - 1) return { ...base, type: "turn.completed", status: "completed" };
        return { ...base, type: "message.completed", messageId: "m" + journalOffset, text };
      });
      const cut = Math.floor(random.next() * (length + 1));
      const replay = async (records: JournalRecord[]) => {
        for (const record of records) {
          const r = await applyLaneRecord(db, a.laneId, record, sink);
          if (r.kind !== "applied" && r.kind !== "duplicate") throw new Error("Journal refused");
        }
      };
      await replay(journal.slice(0, cut));
      db.close();
      db = Store.open({ path, ports, registry, hooks });
      await runRecovery(db);
      await replay(journal.slice(Math.floor(random.next() * (cut + 1))));
      await resolveSends(db);
      const worker = new OutboxWorker(db, { id: "restart" });
      await worker.drain();
      await worker.idle();
      worker.stop();
      counts.repeated += Math.max(0, run.writes.writes.length - 1);
      const applications = db.auditTrail("dispatch.offset", a.laneId).length;
      counts.skipped += Math.max(0, length - applications);
      counts.duplicates += Math.max(0, applications - length);
      if (db.outbox.row(row.id)?.status !== "done") throw new Error("Start unresolved");
      await db.commit(command("stable"), (ctx) => {
        const t = current(ctx, a.taskId);
        if (!t) throw new Error("No attempt");
        return { result: {}, ...handoff(t, sampleCandidate) };
      });
      await db.commit(
        command("verification.result", "module:verification"),
        verificationResult(
          a.taskId,
          a.attemptId,
          { candidate: sampleCandidate, outcome: "pass", evidenceRef: tid("evidence", 1) },
          redactor,
        ),
      );
      if (db.snapshot(["tasks"]).rows[0]?.state !== "awaiting_review") throw new Error("Review missing");
    } finally {
      db.close();
    }
  });
  return { runs, ...counts };
}
