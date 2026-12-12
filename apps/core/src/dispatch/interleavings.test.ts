import { test, expect } from "bun:test";

import { RecordingWritePort } from "../../../../packages/testkit/src/agents/ports.ts";
import { Interleaver, forEachSeed, seeds } from "../kernel/interleave.ts";
import { repair } from "./domain/fix-rounds.ts";
import { cancelAttempt, nextGeneration } from "./domain/owner-commands.ts";
import { initial, move, fence, matches, type Attempt } from "./domain/task-machine.ts";

test("INV-DISPATCH-003 seeded interleavings fence every admitted send", async () => {
  let violations = 0,
    writes = 0,
    retries = 0;
  const runs = await forEachSeed(seeds(5000), async (seed) => {
    const scheduler = new Interleaver(seed),
      agent = new RecordingWritePort();
    let a = move(initial("task_a", "attempt_a", "lane_a"), "running"),
      open = true;
    const revoked = new Set<string>(),
      active = new Set<number>();
    let sequence = 0;
    function queue(source: Attempt, kind: string) {
      const proof = fence(source),
        n = ++sequence;
      scheduler.spawn("gate " + kind, async () => {
        if (!matches(a, proof) || (!open && kind === "answer")) return;
        if (active.size) {
          scheduler.spawn("serial wait", () => queue(source, kind));
          return;
        }
        active.add(n);
        await agent.write(kind, {
          attempt: proof,
          laneId: source.laneId,
          connEpoch: 1,
          claimEpoch: 1,
          outboxId: `effect_${n}`,
          preconditions: {
            controlVersion: proof.controlVersion,
            attemptGeneration: proof.generation,
            mandateVersion: 1,
          },
        });
        scheduler.spawn("result", () => {
          active.delete(n);
        });
      });
    }
    queue(a, "answer");
    scheduler.spawn("owner answer", () => {
      if (open && a.generation === 1) queue(a, "answer");
    });
    scheduler.spawn("cancel", () => {
      const r = cancelAttempt(a, "owner");
      if ("attempt" in r) {
        revoked.add(a.attemptId);
        a = r.attempt;
        open = false;
      }
    });
    scheduler.spawn("request cleared", () => {
      open = false;
    });
    scheduler.spawn("agent exit", () => {
      if (a.state === "running" && a.generation === 1) {
        a = move(a, "failed", "agent_exit");
        open = false;
      }
    });
    scheduler.spawn("core restart", () => {
      a = structuredClone(a);
      active.clear();
    });
    scheduler.spawn("host restart", () => {
      if (a.state === "running" && a.generation === 1) {
        a = move(a, "outcome_unknown", "lane_host_lost");
        open = false;
      }
    });
    scheduler.spawn("verification result", () => {
      if (a.state !== "running" || a.generation !== 1 || open) return;
      a = repair(move(a, "verifying"), "code_fail", 2, true).attempt;
      queue(a, "fix");
    });
    scheduler.spawn("retry", () => {
      const r = nextGeneration(a, "owner", a.state === "failed" ? "retry" : "redispatch", () => ({
        attemptId: "attempt_b",
        laneId: "lane_b",
      }));
      if ("attempt" in r) {
        revoked.add(a.attemptId);
        a = move(r.attempt, "running");
        retries++;
        queue(a, "start");
      }
    });
    let seen = 0;
    for (let step = 0; step < 100; step++) {
      if (!(await scheduler.step())) break;
      for (const msg of agent.writes.slice(seen)) {
        writes++;
        if (revoked.has(msg.ctx.attempt.attemptId) || msg.ctx.attempt.generation !== a.generation) violations++;
      }
      seen = agent.writes.length;
      if (active.size > 1 || violations) throw new Error(scheduler.trace.join(","));
    }
    expect(scheduler.readyCount).toBe(0);
  });
  console.info("interleavings", { runs, writes, retries, violations });
  expect(violations).toBe(0);
  if (runs >= 5000) {
    expect(writes).toBeGreaterThan(0);
    expect(retries).toBeGreaterThan(0);
  }
});
