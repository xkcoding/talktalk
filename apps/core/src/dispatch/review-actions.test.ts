import { test, expect } from "bun:test";

import { tid } from "../authz/testing/builders.ts";
import { OutboxWorker } from "../store/worker.ts";
import { registerFinalize, review, finalize } from "./review-actions.ts";
import { update } from "./rows.ts";
import { verifying, sampleCandidate as c } from "./verification-fixture.ts";
test.each(["mergeConfirmed", "reverifyFailed", "prClosed", "unknown", "blocked"] as const)(
  "INV-DISPATCH-001 accept and %s",
  async (type) => {
    const { store, command, a, registry, read, report, ports } = await verifying();
    const seen: string[] = [];
    registerFinalize(registry, async (msg) => {
      seen.push(msg.candidate.candidateSha);
    });
    const worker = new OutboxWorker(store, { id: "test" });
    try {
      await report("pass");
      const accept = (candidateSha: string) =>
        store.commit(command("task.accept"), review(a.taskId, { type: "accept", candidateSha }));
      expect((await accept("a".repeat(40))).ok).toBe(false);
      expect((await accept(c.candidateSha)).ok).toBe(true);
      worker.start();
      await worker.idle();
      worker.stop();
      expect(seen).toEqual([c.candidateSha]);
      expect(read()?.state).toBe("finalizing");
      const send = (r: Parameters<typeof finalize>[3]) =>
        store.commit(command("finalize." + r.type, "module:verification"), finalize(a.taskId, a.attemptId, c, r));
      expect((await send({ type: "started" })).ok).toBe(true);
      if (type === "prClosed") await send({ type: "prOpened" });
      expect(
        (
          await send(
            type === "blocked"
              ? { type, reason: "merge_conflict" }
              : type === "unknown"
                ? { type, reason: "archive_unconfirmed" }
                : type === "reverifyFailed"
                  ? { type, evidenceRef: tid("evidence", 2) }
                  : { type },
          )
        ).ok,
      ).toBe(true);
      if (type === "blocked") {
        ports.time.advance(1);
        await store.settled();
        expect(read()?.fields["used"]).toBe(1);
      }
      expect(read()?.state).toBe(
        {
          mergeConfirmed: "done",
          reverifyFailed: "failed",
          prClosed: "failed",
          unknown: "outcome_unknown",
          blocked: "running",
        }[type],
      );
      if (type === "mergeConfirmed") expect((await send({ type: "cleanedUp" })).ok).toBe(true);
    } finally {
      worker.stop();
      store.close();
    }
  },
);
test.each(["ended", "sendBack", "discard"])("INV-DISPATCH-006 review %s", async (mode) => {
  const { store, a, command, read, report, commit } = await verifying();
  try {
    await report("pass");
    if (mode === "ended") await commit((t) => update(t, t.a, "fixture", { sessionEnded: true }));
    const r = await store.commit(
      command("review"),
      review(a.taskId, mode === "discard" ? { type: "discard" } : { type: "sendBack", note: "try again" }),
    );
    if (mode === "ended") expect(r).toMatchObject({ ok: false, error: { details: { reason: "session_ended" } } });
    expect(read()?.fields["used"]).toBe(0);
    expect(read()?.state).toBe(mode === "ended" ? "awaiting_review" : mode === "discard" ? "cancelled" : "running");
  } finally {
    store.close();
  }
});
