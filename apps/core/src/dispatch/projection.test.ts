import { test, expect } from "bun:test";

import { active } from "./active-fixture.ts";
import { ttHandler } from "./inbound.ts";
import { projectLane, publishLanes } from "./projection.ts";
import { verifying, sampleCandidate } from "./verification-fixture.ts";

test("INV-DISPATCH-010 progress and owner transitions publish on commit with no polling", async () => {
  const { store, ports, origin, read } = await active();
  const events: unknown[] = [];
  const close = publishLanes(store, (lane, seq) => events.push({ lane, seq }));
  try {
    const tt = ttHandler(store, "/control");
    const before = read();
    for (const kind of ["progress", "blocked"] as const) {
      const callId = ports.ids.id("call");
      expect(
        await tt(origin.laneId, {
          ...origin,
          callId,
          type: "lane.tt",
          op: "report",
          args: { kind, summary: "3/13 tasks" },
        }),
      ).toMatchObject({ ok: true });
      expect(events.at(-1)).toMatchObject({
        seq: store.auditTrail("task", origin.taskId).at(-1)?.seq,
        lane: {
          lastProgress: "3/13 tasks",
          generation: 1,
          fixRounds: { used: 0, max: 2 },
          ...(kind === "progress"
            ? { state: "running", since: before?.since }
            : { state: "blocked", reason: "owner_input", reviewItemsOpen: 1, origin: { callId } }),
        },
      });
    }
    ports.time.advance(3000000);
    await store.settled();
    expect(events).toHaveLength(2);
    expect(store.outbox.rows().filter((r) => r.type.startsWith("agent."))).toEqual([]);
    expect(JSON.stringify(events)).not.toContain("mandate");
  } finally {
    close();
    store.close();
  }
});
test("INV-DISPATCH-005 projection binds evidence and candidate", async () => {
  const { store, report, read } = await verifying();
  try {
    await report("pass");
    const row = read();
    if (!row) throw new Error("missing");
    expect(projectLane(row)).toMatchObject({
      state: "awaiting_review",
      candidate: sampleCandidate,
      evidenceId: expect.any(String),
    });
  } finally {
    store.close();
  }
});
