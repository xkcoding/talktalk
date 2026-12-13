import { test, expect } from "bun:test";

import { AT } from "../authz/testing/builders.ts";
import { applyLaneRecord } from "../lanes/endpoint/apply.ts";
import { runRecovery } from "../store/recovery.ts";
import { OutboxWorker } from "../store/worker.ts";
import { active } from "./active-fixture.ts";
import { naming } from "./dispatch-txn.ts";
import { git } from "./git.ts";
import { journalSink } from "./inbound.ts";
import { registerRecovery } from "./recovery.ts";
import { repository } from "./testing.ts";
import { registerVerification } from "./verification-port.ts";
import { createTree } from "./worktree.ts";

test("INV-DISPATCH-007 a deferred lane verifies work completed while the core was down", async () => {
  const { repo, baseSha } = repository();
  git(repo, ["remote", "add", "origin", repo]);
  const place = naming(repo, "example", 1);
  expect(createTree({ ...place, repo, baseSha }).kind).toBe("completed");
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
