import { test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { OutboxWorker } from "../store/worker.ts";
import { digest } from "./digest.ts";
import { naming } from "./dispatch-txn.ts";
import { repository } from "./testing.ts";
import { verifying, sampleCandidate as c } from "./verification-fixture.ts";
import { handoff, recheckCandidate } from "./verification-port.ts";
import { createTree } from "./worktree.ts";

test("INV-DISPATCH-005 dedupe, cancel stale verification and ignore late results", async () => {
  const { commit, store, calls, read, report } = await verifying();
  const worker = new OutboxWorker(store, { id: "v" });
  try {
    await worker.drain();
    await worker.idle();
    const next = { ...c, candidateSha: "f".repeat(40) };
    await commit((t) => handoff(t, c));
    await commit((t) => handoff(t, next));
    worker.start();
    await worker.idle();
    expect(worker.failures).toEqual([]);
    expect(calls).toEqual([
      "verification.requested:" + c.candidateSha,
      "verification.cancel:" + c.candidateSha,
      "verification.requested:" + next.candidateSha,
    ]);
    const before = read();
    expect(await report("pass")).toMatchObject({ ok: true, value: { ignored: true } });
    expect(read()).toEqual(before);
    await report("pass", next);
    expect(read()?.state).toBe("awaiting_review");
  } finally {
    worker.stop();
    store.close();
  }
});
test.each(["code_fail", "infra_fail", "unclear"] as const)("INV-DISPATCH-006 verifier reports %s", async (outcome) => {
  const { report, read, store } = await verifying();
  try {
    expect(await report(outcome)).toMatchObject({ ok: true });
    expect(read()?.state).toBe(
      outcome === "code_fail" ? "running" : outcome === "infra_fail" ? "verifying" : "outcome_unknown",
    );
    expect(store.outbox.rows().filter((r) => r.type === "agent.turn")).toHaveLength(Number(outcome === "code_fail"));
    expect(read()?.fields["used"]).toBe(Number(outcome === "code_fail"));
  } finally {
    store.close();
  }
});
test("INV-DISPATCH-005 final action blocked on edit and candidate invalidated", async () => {
  const { repo, baseSha } = repository();
  const place = naming(repo, "example", 1);
  createTree({ ...place, repo, baseSha });
  const path = place.worktreePath;
  const next = { ...c, ...digest(place) };
  const { store, command, a, read, report } = await verifying(repo, next);
  try {
    await report("pass");
    const check = (actor = "module:verification") =>
      recheckCandidate(store, command("candidate.recheck", actor), a.taskId, a.attemptId, next);
    expect(await check()).toMatchObject({ value: { valid: true } });
    writeFileSync(join(path, "edit"), "x");
    for (const actor of ["owner", "module:lanes"]) {
      expect(await check(actor)).toMatchObject({ ok: false, error: { code: "not_permitted" } });
      expect(read()?.state).toBe("awaiting_review");
    }
    expect(await check()).toMatchObject({ value: { valid: false } });
    expect(read()?.state).toBe("verifying");
    expect(read()?.fields["candidate"]).toBeUndefined();
  } finally {
    store.close();
  }
});
