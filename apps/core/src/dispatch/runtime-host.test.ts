import { test, expect } from "bun:test";

import type { LaneId } from "@talktalk/protocol";

import { OutboxWorker } from "../store/worker.ts";
import { fixture } from "./fixture.ts";
import { registerHost } from "./lane-start.ts";
import { registerRecovery } from "./recovery.ts";
import { sessionReady } from "./session-start.ts";
import { repository } from "./testing.ts";
import { registerFence, registerWorktree } from "./worktree.ts";

const status = (laneId: LaneId) => ({
  type: "lane.status" as const,
  laneId,
  connEpoch: 7,
  agentRunning: true,
  agentPid: 2,
  journalHead: 0,
  nonce: 0,
  journalAvailable: true,
});

test("INV-DISPATCH-007 ambiguous host start confirmed at runtime schedules exactly one first turn", async () => {
  const { store, registry, start } = await fixture({}, (r) => {
    registerFence(r);
    registerWorktree(r);
  });
  let attempts = 0;
  registerHost(
    registry,
    {
      start: async () => {
        attempts++;
        return { kind: "ambiguous" };
      },
      alive: async (lane) => status(lane),
    },
    sessionReady,
  );
  const watch = await registerRecovery(store, {
    restore: () => true,
    probe: async (lane) => ({ state: "live", status: status(lane) }),
    replay: async () => {},
    attach: async () => {},
  })();
  const worker = new OutboxWorker(store, { id: "runtime" });
  try {
    const { repo, baseSha } = await repository();
    await start(repo, baseSha);
    worker.start();
    await worker.idle();
    expect(worker.failures).toEqual([]);
    expect(attempts).toBe(1);
    expect(store.outbox.rows().find((r) => r.type === "dispatch.host")).toMatchObject({
      status: "done",
      phase: "probe",
    });
    expect(watch.errors()).toEqual([]);
    expect(
      store.outbox
        .rows()
        .filter((r) => r.type === "agent.start")
        .map((r) => r.payload),
    ).toMatchObject([{ connEpoch: 7 }]);
  } finally {
    worker.stop();
    watch.close();
    store.close();
  }
}, 30000);
