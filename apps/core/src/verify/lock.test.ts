import { test, expect } from "bun:test";

import { naming } from "../dispatch/dispatch-txn.ts";
import { repository } from "../dispatch/testing.ts";
import { createTree } from "../dispatch/worktree.ts";
import { fakeStore, commitWrites, FX, effect } from "../store/testing/fixture.ts";
import { evidenceFiles } from "./evidence.ts";
import { acquire, renew, release, lockName, registerLock, guard } from "./lock.ts";
import { publish } from "./orchestrator.ts";
import { taskAccept } from "./preflight.ts";
import { rig } from "./verification-rig.ts";

test("INV-FINAL-001 remote preflight fails before acceptance or lock", async () => {
  const { store, command, msg, seal, redactor, read, control } = await rig();
  try {
    const sealed = await seal();
    await store.commit(command("verification.result", "module:verification"), publish(msg, sealed, redactor));
    const args = { taskId: msg.attempt.taskId, candidateSha: msg.candidate.candidateSha, confirmedItemIds: [] };
    expect(
      await taskAccept(store, command("task.accept"), args, evidenceFiles(control, redactor), async () => false),
    ).toMatchObject({ ok: false, error: { code: "finalize_preflight_failed", details: { check: "remote" } } });
    expect(read().a.state).toBe("awaiting_review");
    expect(store.outbox.rows().some((r) => r.type === "finalize.requested")).toBe(false);
  } finally {
    store.close();
  }
});
test("INV-FINAL-003 two real worktrees serialize under one key, a second repo proceeds", async () => {
  const { repo, baseSha } = await repository();
  const names: string[] = [];
  for (const name of ["first", "second"]) {
    const lane = { ...naming(repo, name, 1), repo, baseSha };
    expect((await createTree(lane)).kind).toBe("completed");
    names.push(await lockName(lane));
  }
  const common = await lockName(repo);
  expect(names).toEqual([common, common]);
  const { store } = fakeStore(2, { volatile: true });
  try {
    expect(await acquire(store, await lockName((await repository()).repo), "third")).toBeDefined();
    for (let mask = 0; mask < 32; mask++) {
      const remaining = [3, 3];
      const history: number[] = [];
      const held = new Map<number, NonNullable<Awaited<ReturnType<typeof acquire>>>>();
      for (let step = 0; step < 12 && history.length < 6; step++) {
        let who = (mask >> step) & 1;
        if (!remaining[who] || (step >= 6 && held.has(1 - who))) who = 1 - who;
        const lock = held.get(who) ?? (await acquire(store, common, String(who)));
        if (!lock) continue;
        held.set(who, lock);
        history.push(who);
        remaining[who] = (remaining[who] ?? 0) - 1;
        if (!remaining[who]) {
          expect(await release(store, lock)).toBe(true);
          held.delete(who);
        }
      }
      expect(["000111", "111000"]).toContain(history.join(""));
    }
  } finally {
    store.close();
  }
}, 30000);
test("INV-FINAL-003 expired holder cannot renew, release or cross the send gate", async () => {
  const { store, ports } = fakeStore();
  registerLock(store.registry);
  try {
    const old = await acquire(store, "repo", "a", 100);
    if (!old) throw Error();
    ports.time.advance(80);
    expect(await renew(store, old, 100)).toBe(true);
    ports.time.advance(30);
    expect(await acquire(store, "repo", "b")).toBeUndefined();
    await commitWrites(store, { effects: [effect(FX.probeable, "push", { preconditions: [guard(old)] })] });
    const row = store.outbox.rows()[0];
    if (!row) throw Error();
    const token = await store.outbox.claim(row.id, "worker", 1000);
    ports.time.advance(80);
    const next = await acquire(store, "repo", "b");
    expect(next?.epoch).toBe(2);
    expect(await renew(store, old)).toBe(false);
    expect(await release(store, old)).toBe(false);
    expect(await store.outbox.markInFlight(row.id, token ?? 0, "worker")).toMatchObject({
      ok: false,
      reason: "superseded",
    });
  } finally {
    store.close();
  }
});
