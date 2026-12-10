// Fake-dialect normalization edge cases: unknown never becomes success, nothing is dropped silently.
import { describe, expect, test } from "bun:test";

import { startRun } from "./scenarios.ts";
import { emit, expectTurnStart, script } from "./script.ts";

const started = emit("session/started", { sessionId: "s1" });

describe("turn and item lifecycle", () => {
  test.each([
    ["cancelled", { turnId: "t1", status: "cancelled" }, "unknown"],
    ["timed_out", { turnId: "t1", status: "timed_out" }, "unknown"],
    ["missing", { turnId: "t1" }, "unknown"],
    ["failed", { turnId: "t1", status: "failed" }, "failed"],
    ["completed", { turnId: "t1", status: "completed" }, "completed"],
  ])("turn status %s is reported as %s", async (_name, params, status) => {
    const run = await startRun("in-process", script("status", [started, emit("turn/completed", params)]));
    expect(run.log.events.at(-1)).toMatchObject({ type: "turn.completed", status });
  });

  test("a turn that completes without starting releases the requested turn", async () => {
    const agent = script("no-start", [
      started,
      expectTurnStart(1, "go"),
      emit("turn/completed", { turnId: "t1", status: "failed" }),
      expectTurnStart(2, "again"),
    ]);
    const run = await startRun("in-process", agent);
    await run.log.until("session.started");
    await run.session.send({ text: "go" }, run.ctx());
    expect(run.session.snapshot().state).toBe("idle");
    expect((await run.session.send({ text: "again" }, run.ctx())).ok).toBe(true);
  });

  test("resumed history does not close a live item", async () => {
    const agent = script("history", [
      started,
      emit("item/started", { itemId: "i1", turnId: "t1", kind: "command" }),
      emit("item/completed", { itemId: "i1", turnId: "t0", status: "completed", historical: true }),
    ]);
    const run = await startRun("in-process", agent);
    expect(run.session.snapshot().openItems).toEqual(["i1"]);
    expect(run.log.events.at(-1)).toMatchObject({ type: "item.completed", historical: true });
  });
});
