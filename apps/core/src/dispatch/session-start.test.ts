import { test, expect } from "bun:test";

import { startRun } from "../../../../packages/testkit/src/agents/scenarios.ts";
import { script, emit, expectTurnStart } from "../../../../packages/testkit/src/agents/script.ts";
import { refuse } from "../adapters/contract.ts";
import { Redactor } from "../secrets/redaction.ts";
import { InjectedCrash } from "../store/testing/faults.ts";
import { OutboxWorker } from "../store/worker.ts";
import { fixture } from "./fixture.ts";
import { current, decodeTask } from "./rows.ts";
import { firstTurn, registerSessionStart, sessionReady, type Sessions } from "./session-start.ts";
import { registerFence } from "./worktree.ts";

async function queued(startSession: Sessions["start"], beforeCommit = () => {}) {
  const f = await fixture({ beforeCommit }, registerFence);
  registerSessionStart(f.registry, { live: new Map(), start: startSession, redactor: new Redactor() }, () => ({}));
  await f.start();
  const task = decodeTask(f.store.snapshot(["tasks"]).rows[0]);
  if (!task) throw new Error("Missing task");
  const ready = await f.store.commit(f.command("host.ready"), (ctx) => {
    const t = current(ctx, task.a.taskId);
    if (!t) throw new Error("No attempt");
    return {
      ...sessionReady(t, 1),
      supersede: [{ serialKey: "attempt:" + t.a.attemptId, reason: "fixture", decider: "fixture" }],
      result: {},
    };
  });
  if (!ready.ok) throw new Error(ready.error.message);
  return { ...f, task };
}
test("INV-DISPATCH-010 first turn runs once with C2 identity and publishes after the gate commits", async () => {
  const lines: string[] = [];
  const { store, task } = await queued(async (identity, ctx) => {
    const run = await startRun(
      "in-process",
      script("first", [emit("session/started", { sessionId: "s" }), expectTurnStart(1, firstTurn(task.place))]),
      { identity },
    );
    await run.log.until("session.started");
    const write = run.writes.write.bind(run.writes);
    run.writes.write = (line, effect) => {
      if (effect.outboxId === ctx.outboxId && effect.claimEpoch === ctx.claimEpoch) lines.push(line);
      return write(line, effect);
    };
    return { ok: true, value: run.session };
  });
  try {
    const events: string[] = [];
    store.subscribe(["tasks"], (e) => {
      if (e.kind === "row") events.push(e.row.state + " " + store.outbox.rows().at(-1)?.status);
    });
    const worker = new OutboxWorker(store, { id: "start" });
    await worker.drain();
    await worker.idle();
    expect(worker.failures).toEqual([]);
    expect(events).toEqual(["running in_flight"]);
    expect(store.outbox.rows().at(-1)).toMatchObject({
      class: "once",
      serialKey: "attempt:" + task.a.attemptId,
      status: "done",
    });
    expect(lines).toHaveLength(1);
    const text = firstTurn(task.place);
    for (const part of [
      "example/tasks.md",
      "tt report ready",
      "tt ask",
      "Do not push, merge or archive",
      task.place.baseSha,
      task.place.worktreePath,
    ])
      expect(text).toContain(part);
    expect(new Redactor().text(text)).toEqual(text);
  } finally {
    store.close();
  }
});
const refuseStart = async () => refuse("not_ready", "login required");
test("INV-DISPATCH-010 a fault before commit leaves both the task and first send untouched", async () => {
  let fail = false;
  const { store } = await queued(refuseStart, () => {
    if (fail) throw new InjectedCrash();
  });
  try {
    const row = store.outbox.claimable()[0];
    if (!row) throw new Error("No effect");
    const epoch = await store.outbox.claim(row.id, "w", 1000);
    fail = true;
    expect((await store.outbox.markInFlight(row.id, epoch ?? 0, "w")).ok).toBe(false);
    expect(store.snapshot(["tasks"]).rows[0]?.state).toBe("queued");
    expect(store.outbox.row(row.id)?.status).toBe("claimed");
  } finally {
    store.close();
  }
});
test("INV-DISPATCH-010 start refusal keeps the worktree and never retries", async () => {
  const { store, task } = await queued(refuseStart);
  try {
    const worker = new OutboxWorker(store, { id: "start" });
    await worker.drain();
    await worker.idle();
    expect(store.snapshot(["tasks"]).rows[0]).toMatchObject({
      state: "failed",
      reason: "agent_start",
      fields: { failure: "login required", worktreePath: task.place.worktreePath },
    });
    expect(store.outbox.claimable().map((r) => r.type)).toEqual(["dispatch.stop"]);
  } finally {
    store.close();
  }
});
