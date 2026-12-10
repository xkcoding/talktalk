// Lane control port: pinned agent path and the cancel fallback (task 1.2a).
import { describe, expect, test } from "bun:test";

import { cancelWithFallback, type OpResult, type WriteAccepted } from "./contract.ts";
import { cancels, runScenario, SCENARIOS } from "./families.ts";
import { ScriptedLaneControl } from "./lane-control.ts";
import { VirtualScheduler } from "./ports.ts";

const interruptReordered = SCENARIOS.find((scenario) => scenario.family === "interrupt-reordered");

test("agentRealPath is pinned at lane start even when PATH resolution changes", () => {
  const pinned = "/opt/homebrew/Cellar/fake/1.0.0/bin/fake";
  const resolutions = [pinned, "/opt/homebrew/Cellar/fake/1.1.0/bin/fake"];
  let calls = 0;
  const lane = new ScriptedLaneControl({ resolveAgentPath: () => resolutions[calls++] ?? "unexpected" });
  const first = lane.agentRealPath;
  const second = lane.agentRealPath;
  expect([first, second]).toEqual([pinned, pinned]);
  expect(calls).toBe(1);
});

const ok: OpResult<WriteAccepted> = { ok: true, value: { delivery: "accepted_locally", outboxId: "effect_x" } };

describe("cancel fallback through the lane control port", () => {
  test.each(["in-process", "stdio"] as const)(
    "%s: a command surviving interrupt is killed through the port and the session stays open",
    async (mode) => {
      if (interruptReordered === undefined) throw new Error("scenario missing");
      const run = await runScenario(mode, interruptReordered);
      const report = cancels.get(run);
      expect(report?.interrupt.ok).toBe(true);
      expect(report?.killed).toEqual({ killed: 1, pids: [4242] });
      expect(run.lane.kills).toHaveLength(1);
      // The agent exits on its own later (after the scripted delay), not because of the kill.
      const exitAfterKill = run.log.events.findIndex((event) => event.type === "process.exited");
      const completedAt = run.log.events.findIndex((event) => event.type === "turn.completed");
      expect(exitAfterKill).toBeGreaterThan(completedAt + 1);
      expect(run.log.events.some((event) => event.type === "session.error")).toBe(false);
    },
  );

  test.each<[string, boolean, number[], number]>([
    ["nothing left anywhere", false, [], 0],
    ["the adapter still sees a command item", true, [7], 1],
    ["only the lane still sees a command process", false, [7], 1],
  ])("%s", async (_name, itemsOpen, pids, kills) => {
    const lane = new ScriptedLaneControl({ resolveAgentPath: () => "/opt/fake", commandPids: pids });
    const steps: string[] = [];
    const report = await cancelWithFallback(
      {
        interrupt: () => (steps.push("interrupt"), Promise.resolve(ok)),
        clean: () => (steps.push("clean"), Promise.resolve(ok)),
        commandsRunning: () => (steps.push("check"), itemsOpen),
      },
      lane,
      { scheduler: new VirtualScheduler(), stepTimeoutMs: 1000 },
    );
    expect(steps).toEqual(["interrupt", "clean", "check"]);
    expect(lane.kills).toHaveLength(kills);
    expect(report.killed === undefined).toBe(kills === 0);
    expect(report.clean).toEqual(ok);
  });

  test("a hung interrupt is bounded by the scheduler and the fallback kill still runs", async () => {
    const lane = new ScriptedLaneControl({ resolveAgentPath: () => "/opt/fake", commandPids: [9] });
    const scheduler = new VirtualScheduler();
    const hung = new Promise<OpResult<WriteAccepted>>(() => undefined);
    const cancel = cancelWithFallback(
      { interrupt: () => hung, clean: () => hung, commandsRunning: () => false },
      lane,
      { scheduler, stepTimeoutMs: 100 },
    );
    await scheduler.whenPending();
    scheduler.advance(100);
    await scheduler.whenPending();
    scheduler.advance(100);
    const report = await cancel;
    expect(report.interrupt).toEqual({ ok: false, refusal: { code: "transport_lost", reason: "step_timeout" } });
    expect(report.clean).toEqual({ ok: false, refusal: { code: "transport_lost", reason: "step_timeout" } });
    expect(report.killed).toEqual({ killed: 1, pids: [9] });
  });

  test("a rejecting step counts as failed and the process check and kill still run", async () => {
    const lane = new ScriptedLaneControl({ resolveAgentPath: () => "/opt/fake", commandPids: [5] });
    const report = await cancelWithFallback(
      {
        interrupt: () => Promise.reject(new Error("transport gone")),
        clean: () => Promise.reject(new Error("transport gone")),
        commandsRunning: () => false,
      },
      lane,
      { scheduler: new VirtualScheduler(), stepTimeoutMs: 100 },
    );
    expect(report.interrupt).toEqual({ ok: false, refusal: { code: "transport_lost", reason: "step_failed" } });
    expect(report.clean).toEqual({ ok: false, refusal: { code: "transport_lost", reason: "step_failed" } });
    expect(report.killed).toEqual({ killed: 1, pids: [5] });
  });

  test("a step that rejects after its timeout is handled, not left unhandled", async () => {
    const lane = new ScriptedLaneControl({ resolveAgentPath: () => "/opt/fake" });
    const scheduler = new VirtualScheduler();
    const late = Promise.withResolvers<OpResult<WriteAccepted>>();
    const cancel = cancelWithFallback({ interrupt: () => late.promise, commandsRunning: () => false }, lane, {
      scheduler,
      stepTimeoutMs: 100,
    });
    await scheduler.whenPending();
    scheduler.advance(100);
    const report = await cancel;
    late.reject(new Error("rejected after the deadline"));
    expect(report.interrupt).toMatchObject({ refusal: { reason: "step_timeout" } });
  });
});
