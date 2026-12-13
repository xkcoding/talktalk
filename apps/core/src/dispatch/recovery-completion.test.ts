import { test, expect } from "bun:test";

import { AT } from "../authz/testing/builders.ts";
import { applyLaneRecord } from "../lanes/endpoint/apply.ts";
import { runRecovery } from "../store/recovery.ts";
import { OutboxWorker } from "../store/worker.ts";
import { active } from "./active-fixture.ts";
import { naming } from "./dispatch-txn.ts";
import { move } from "./domain/task-machine.ts";
import { git } from "./git.ts";
import { journalSink, ttHandler } from "./inbound.ts";
import { projectLane } from "./projection.ts";
import { registerSampling } from "./quiescence.ts";
import { registerRecovery } from "./recovery.ts";
import { current, update } from "./rows.ts";
import { repository } from "./testing.ts";
import { registerVerification } from "./verification-port.ts";
import { createTree } from "./worktree.ts";

test("INV-DISPATCH-007 a deferred lane verifies work completed while the core was down", async () => {
  const { repo, baseSha } = await repository();
  await git(repo, ["remote", "add", "origin", repo]);
  const place = naming(repo, "example", 1);
  expect((await createTree({ ...place, repo, baseSha })).kind).toBe("completed");
  const { store, registry, origin, ports, read } = await active(undefined, repo);
  const calls: string[] = [];
  registerVerification(
    registry,
    async (type) => {
      calls.push(type);
    },
    50,
  );
  const worker = new OutboxWorker(store, { id: "recovered" });
  let responsive = false;
  registerRecovery(store, {
    restore: () => true,
    probe: async (laneId) =>
      responsive
        ? {
            state: "live",
            status: {
              type: "lane.status",
              laneId,
              connEpoch: 1,
              agentRunning: false,
              agentPid: null,
              journalHead: 1,
              nonce: 0,
              journalAvailable: true,
            },
          }
        : { state: "unresponsive", journalHead: 1 },
    attach: async () => {
      calls.push("attach");
    },
    replay: async (lane) => {
      const sink = journalSink((laneId, _text, journalOffset) => ({
        type: "turn.completed",
        status: "completed",
        turnId: "turn1",
        origin,
        observedAt: AT,
        source: { kind: "journal", connEpoch: 1, laneId, journalOffset },
      }));
      await applyLaneRecord(
        store,
        lane,
        { offset: 1, connEpoch: 1, dir: "in", line: "completed", at: { wallMs: 0, monoMs: 0 } },
        sink,
      );
    },
  });
  try {
    await runRecovery(store);
    expect(read()).toMatchObject({ state: "blocked", fields: { reconnectBlocked: true } });
    responsive = true;
    await runRecovery(store);
    expect(read()).toMatchObject({ state: "running", fields: { turnComplete: true, sessionEnded: true } });
    worker.start();
    for (let i = 0; i < 2; i++) {
      ports.time.advance(50);
      await store.settled();
      await worker.idle();
      expect(worker.failures).toEqual([]);
    }
    expect(read()?.state).toBe("verifying");
    expect(calls).toEqual(["verification.requested"]);
  } finally {
    worker.stop();
    store.close();
  }
}, 30000);

test.each(["state", "report", "journal"])(
  "INV-DISPATCH-007 same-run %s progress clears the reconnect warning",
  async (mode) => {
    const { store, origin, read, ports, command } = await active();
    registerSampling(store.registry, () => ({}));
    registerRecovery(store, {
      restore: () => true,
      probe: async () => ({ state: "unresponsive", journalHead: 0 }),
      replay: async () => {},
      attach: async () => {},
    });
    try {
      await runRecovery(store);
      expect(read()?.fields["reconnectPending"]).toBe(true);
      if (mode === "state") {
        await store.commit(command("fixture.advance"), (ctx) => {
          const t = current(ctx, origin.taskId);
          if (!t) throw new Error("missing");
          return { result: {}, ...update(t, move(t.a, "running"), "fixture", { lastProgress: "resumed" }) };
        });
      } else if (mode === "report") {
        const report = ttHandler(store, "/control");
        expect(
          await report(origin.laneId, {
            ...origin,
            type: "lane.tt",
            op: "report",
            args: { kind: "ready", summary: "resumed" },
            callId: ports.ids.id("call"),
          }),
        ).toMatchObject({ ok: true });
      } else {
        await applyLaneRecord(
          store,
          origin.laneId,
          { offset: 1, connEpoch: 1, dir: "in", line: "completed", at: { wallMs: 0, monoMs: 0 } },
          journalSink((laneId, _text, journalOffset) => ({
            type: "turn.completed",
            status: "completed",
            turnId: "turn1",
            origin,
            observedAt: AT,
            source: { kind: "journal", connEpoch: 1, laneId, journalOffset },
          })),
        );
      }
      const row = read();
      if (!row) throw new Error("missing");
      expect(row.fields["reconnectPending"]).toBeUndefined();
      expect(row.fields["reconnectBlocked"]).toBeUndefined();
      expect(row.state).toBe("running");
      expect(projectLane(row)).toMatchObject({
        reviewItemsOpen: 0,
        lastProgress: mode === "journal" ? null : "resumed",
      });
    } finally {
      store.close();
    }
  },
);

test("INV-DISPATCH-007 classification resumes an already persisted completion without a fresh event", async () => {
  const { store, command, origin, read } = await active();
  try {
    await store.commit(command("completed"), (ctx) => {
      const t = current(ctx, origin.taskId);
      if (!t) throw new Error("missing");
      return { result: {}, ...update(t, t.a, "fixture", { turnComplete: true }) };
    });
    let retry = false;
    registerRecovery(store, {
      restore: () => true,
      probe: async () => (retry ? { state: "lost", journalHead: 1 } : { state: "unresponsive", journalHead: 1 }),
      replay: async () => {},
      attach: async () => {},
    });
    await runRecovery(store);
    expect(read()?.fields["reconnectBlocked"]).toBe(true);
    retry = true;
    await runRecovery(store);
    expect(read()?.state).toBe("running");
    expect(read()?.fields["sessionEnded"]).toBe(true);
  } finally {
    store.close();
  }
});

test.each(["replay", "attach"])(
  "INV-DISPATCH-007 late journal after %s timeout cannot confirm attachment",
  async (mode) => {
    const { store, origin, read, ports } = await active();
    const waiting = Promise.withResolvers<void>();
    const stalled = Promise.withResolvers<void>();
    let retry = false;
    let attached = false;
    registerSampling(store.registry, () => ({}));
    registerRecovery(store, {
      restore: () => true,
      probe: async (laneId) => ({
        state: "live",
        status: {
          type: "lane.status",
          laneId,
          connEpoch: 1,
          agentRunning: !(retry && mode === "replay"),
          agentPid: retry && mode === "replay" ? null : 2,
          journalHead: retry && mode === "replay" ? 2 : 1,
          nonce: 0,
          journalAvailable: true,
        },
      }),
      replay: async () => {
        if (mode === "replay" && !retry) {
          waiting.resolve();
          await stalled.promise;
        }
      },
      attach: async () => {
        if (mode === "attach" && !retry) {
          waiting.resolve();
          await stalled.promise;
        } else attached = true;
      },
    });
    try {
      const boot = runRecovery(store);
      await waiting.promise;
      ports.time.advance(30000);
      await boot;
      expect(read()?.fields["reconnectReason"]).toBe(mode + "_timeout");
      const sink = journalSink((laneId, _text, journalOffset) => ({
        type: "turn.completed",
        status: "completed",
        turnId: "turn1",
        origin,
        observedAt: AT,
        source: { kind: "journal", connEpoch: 1, laneId, journalOffset },
      }));
      await applyLaneRecord(
        store,
        origin.laneId,
        { offset: 1, connEpoch: 1, dir: "in", line: "completed", at: { wallMs: 0, monoMs: 0 } },
        sink,
      );
      const late = read();
      if (!late) throw new Error("missing row");
      expect(attached).toBe(false);
      expect(late.fields["turnComplete"]).toBe(true);
      expect(late.state).toBe("blocked");
      expect(late.fields["reconnectPending"]).toBe(true);
      expect(projectLane(late)).toMatchObject({ reviewItemsOpen: 1, lastProgress: expect.stringContaining("重启") });
      const report = ttHandler(store, "/control");
      expect(
        await report(origin.laneId, {
          ...origin,
          type: "lane.tt",
          op: "report",
          args: { kind: "ready", summary: "completed" },
          callId: ports.ids.id("call"),
        }),
      ).toMatchObject({ ok: true });
      expect(read()?.fields["reconnectPending"]).toBe(true);
      if (mode === "replay") {
        await applyLaneRecord(
          store,
          origin.laneId,
          { offset: 2, connEpoch: 1, dir: "in", line: "exited", at: { wallMs: 0, monoMs: 0 } },
          journalSink((laneId, _text, journalOffset) => ({
            type: "process.exited",
            code: 0,
            signal: null,
            openItems: [],
            origin,
            observedAt: AT,
            source: { kind: "journal", connEpoch: 1, laneId, journalOffset },
          })),
        );
        expect(read()?.fields["sessionEnded"]).toBe(true);
        expect(read()?.fields["reconnectPending"]).toBe(true);
      }
      retry = true;
      await runRecovery(store);
      expect(attached).toBe(mode === "attach");
      expect(read()?.state).toBe("running");
      expect(read()?.fields["reconnectPending"]).toBeUndefined();
    } finally {
      stalled.resolve();
      store.close();
    }
  },
);
