import { test, expect } from "bun:test";

import * as fc from "fast-check";

import { AT, tid } from "../authz/testing/builders.ts";
import { applyLaneRecord } from "../lanes/endpoint/apply.ts";
import { count } from "../store/testing/fixture.ts";
import { active } from "./active-fixture.ts";
import { initial } from "./domain/task-machine.ts";
import { checkInbound, journalSink, ttHandler } from "./inbound.ts";
import { registerSampling } from "./quiescence.ts";
test("INV-DISPATCH-002 10000 fuzzed tuples and terminal timings", () => {
  const a = initial(tid("task", 1), tid("attempt", 1), tid("lane", 1));
  const n = fc.integer({ min: 1, max: 3 });
  fc.assert(
    fc.property(n, n, n, n, fc.boolean(), (task, attempt, lane, generation, closed) => {
      const ref = { taskId: tid("task", task), attemptId: tid("attempt", attempt), generation };
      const rejected = checkInbound({ ...a, state: closed ? "failed" : "running" }, tid("lane", lane), ref);
      return (rejected === undefined) === (!closed && task === 1 && attempt === 1 && lane === 1 && generation === 1);
    }),
    { numRuns: 10000, seed: 312 },
  );
});
test("INV-DISPATCH-002 INV-DISPATCH-007 journal replay is once only; a forged completion stays text", async () => {
  const { store, read, origin } = await active();
  try {
    const sink = journalSink((laneId, text, journalOffset) => ({
      type: "message.completed",
      messageId: "m",
      turnId: "turn1",
      text,
      origin,
      observedAt: AT,
      source: { kind: "journal", connEpoch: 1, laneId, journalOffset },
    }));
    const apply = (offset: number) =>
      applyLaneRecord(
        store,
        origin.laneId,
        { offset, connEpoch: 1, dir: "in", line: "done verified accepted " + offset, at: { wallMs: 0, monoMs: 0 } },
        sink,
      );
    for (let i = 0; i <= 50; i++) expect((await apply(i)).kind).toBe("applied");
    const before = read();
    for (let i = 41; i <= 50; i++) expect((await apply(i)).kind).toBe("duplicate");
    expect(read()).toEqual(before);
    await apply(51);
    expect(read()).toMatchObject({ state: "running", fields: { lastMessage: "done verified accepted 51" } });
  } finally {
    store.close();
  }
});
test("INV-DISPATCH-002 wrong lanes, stale tuples and escaping artifacts only audit; ready waits for turn end", async () => {
  const { store, origin, ports, read } = await active();
  try {
    const tt = ttHandler(store, "/control");
    const call = {
      ...origin,
      type: "lane.tt",
      op: "report",
      args: { kind: "ready", summary: "done" },
      callId: ports.ids.id("call"),
    } as const;
    const before = read();
    expect(await tt(tid("lane", 2), call)).toMatchObject({ error: { code: "lane_mismatch" } });
    expect(await tt(origin.laneId, { ...call, generation: 2, callId: ports.ids.id("call") })).toMatchObject({
      error: { code: "stale_generation" },
    });
    for (const path of ["../../outside", "symlink"])
      expect(
        await tt(origin.laneId, { ...call, op: "artifact.add", args: { path }, callId: ports.ids.id("call") }),
      ).toMatchObject({ error: { details: { reason: "path_outside_worktree" } } });
    expect(read()).toEqual(before);
    expect(store.auditTrail("lane", origin.laneId)).toHaveLength(3);
    expect(await tt(origin.laneId, call)).toMatchObject({ ok: true });
    expect(read()).toMatchObject({ state: "running", fields: { turnComplete: false, ready: true } });
    await tt(origin.laneId, {
      ...call,
      args: { kind: "blocked", summary: "input needed" },
      callId: ports.ids.id("call"),
    });
    expect(read()).toMatchObject({ state: "blocked", reason: "owner_input" });
  } finally {
    store.close();
  }
});
test("INV-DISPATCH-002 only the authenticated lane snapshot is attached, repeated calls reuse the receipt", async () => {
  const { store, origin, ports } = await active();
  try {
    const tt = ttHandler(store, "/control"),
      sha256 = "a".repeat(64);
    const snapshot = { sha256, bytes: 1, file: "/control/lanes/" + origin.laneId + "/artifacts/" + sha256 };
    const call = {
      ...origin,
      type: "lane.tt",
      op: "artifact.add",
      args: { path: "file", snapshot },
      callId: ports.ids.id("call"),
    } as const;
    const result = await tt(origin.laneId, call);
    expect(result).toMatchObject({ ok: true });
    expect(await tt(origin.laneId, call)).toEqual(result);
  } finally {
    store.close();
  }
});

test.each([true, false])(
  "INV-DISPATCH-005 ready and turn completion share one check, ready first %s",
  async (readyFirst) => {
    const { store, ports, registry, origin, path, read } = await active();
    try {
      registerSampling(registry, () => ({}), 50);
      const tt = ttHandler(store, "/control");
      const ready = () =>
        tt(origin.laneId, {
          ...origin,
          type: "lane.tt",
          op: "report",
          args: { kind: "ready", summary: "review" },
          callId: ports.ids.id("call"),
        });
      const sink = journalSink((laneId, _line, journalOffset) => ({
        type: "turn.completed",
        status: "completed",
        turnId: "turn1",
        origin,
        observedAt: AT,
        source: { kind: "journal", connEpoch: 1, laneId, journalOffset },
      }));
      const end = () =>
        applyLaneRecord(
          store,
          origin.laneId,
          { offset: 0, connEpoch: 1, dir: "in", line: "done", at: { wallMs: 0, monoMs: 0 } },
          sink,
        );
      const pending = () => count(path, "timers", "kind = 'dispatch.sample' AND armed = 1");
      if (readyFirst) {
        await ready();
        await ready();
        expect(pending()).toBe(1);
        ports.time.advance(1);
        await store.settled();
        expect(read()?.fields["turnComplete"]).toBe(false);
        expect(store.outbox.claimable()).toHaveLength(0);
      }
      await end();
      await ready();
      expect(pending()).toBe(1);
      ports.time.advance(51);
      await store.settled();
      expect(store.outbox.claimable().map((r) => r.type)).toEqual(["dispatch.sample"]);
      await ready();
      expect(pending()).toBe(0);
    } finally {
      store.close();
    }
  },
);
