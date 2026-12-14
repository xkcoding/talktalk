import { test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { OutboxWorker } from "../store/worker.ts";
import { active } from "./active-fixture.ts";
import { digest } from "./digest.ts";
import { naming } from "./dispatch-txn.ts";
import { git } from "./git.ts";
import { trigger } from "./quiescence.ts";
import { current, update } from "./rows.ts";
import { repository } from "./testing.ts";
import { verifying, sampleCandidate as c } from "./verification-fixture.ts";
import { registerVerification, handoff, recheckCandidate } from "./verification-port.ts";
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
  const { repo, baseSha } = await repository();
  const place = naming(repo, "example", 1);
  await createTree({ ...place, repo, baseSha });
  const path = place.worktreePath;
  const next = { ...c, ...(await digest(place)) };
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

test("INV-DISPATCH-005 terminal edits while verifying automatically replace the candidate", async () => {
  const { repo, baseSha } = await repository();
  await git(repo, ["remote", "add", "origin", repo]);
  const place = naming(repo, "example", 1);
  expect((await createTree({ ...place, repo, baseSha })).kind).toBe("completed");
  const { store, registry, read, ports, command, a } = await active(undefined, repo);
  const calls: string[] = [];
  registerVerification(
    registry,
    async (type, msg) => {
      calls.push(type + ":" + msg.candidate.candidateSha);
    },
    50,
  );
  const worker = new OutboxWorker(store, { id: "sampling" });
  try {
    await store.commit(command("turn.completed"), (ctx) => {
      const t = current(ctx, a.taskId);
      if (!t) throw new Error("missing");
      return { result: {}, ...update(t, a, "fixture", { turnComplete: true }), ...trigger(t, "turn1") };
    });
    worker.start();
    const step = async () => {
      ports.time.advance(50);
      await store.settled();
      await worker.idle();
      expect(worker.failures).toEqual([]);
    };
    await step();
    await step();
    expect(read()?.state).toBe("verifying");
    expect(calls).toHaveLength(1);
    await step();
    await step();
    expect(store.outbox.rows().filter((r) => r.type === "dispatch.candidate")).toHaveLength(1);
    writeFileSync(join(place.worktreePath, "edit"), "new");
    await step();
    await step();
    expect(calls).toHaveLength(3);
    expect(calls[1]).toBe(calls[0]?.replace("requested", "cancel"));
    expect(calls[2]).toStartWith("verification.requested:");
    expect(calls[2]).not.toBe(calls[0]);
  } finally {
    worker.stop();
    store.close();
  }
}, 30000);
