import { test, expect } from "bun:test";

import { STATES, stateIds, reasonIds, type AttemptId, type LaneId } from "@talktalk/protocol";
import * as fc from "fast-check";

import { initial, move, replaceAttempt, ended, fence, matches } from "./task-machine.ts";

const start = initial("task_t", "attempt_a", "lane_a");
test("INV-DISPATCH-008 waiting keeps the fence, verification invalidates it, one active generation", () => {
  const running = move(start, "running");
  const proof = fence(running);
  const back = move(move(move(move(running, "waiting_approval"), "running"), "blocked", "owner_input"), "running");
  expect(matches(back, proof)).toBe(true);
  const verifying = move(back, "verifying");
  expect(matches(verifying, proof)).toBe(false);
  expect(() => replaceAttempt(back, "attempt_b", "lane_b")).toThrow();
  const first = move(verifying, "failed", "tests");
  const second = move(replaceAttempt(first, "attempt_b", "lane_b"), "outcome_unknown", "setup_unconfirmed");
  const third = replaceAttempt(second, "attempt_c", "lane_c");
  expect([first, second, third].map((a) => [a.generation, ended(a.state)])).toEqual([
    [1, true],
    [2, true],
    [3, false],
  ]);
  expect(() => move(start, "failed", "lost_contact")).toThrow();
  expect(() => move(start, "awaiting_review")).toThrow();
});

test("INV-DISPATCH-008 10000 sequences of owner, adapter, tt, effect, timer and restart inputs stay in C0", () => {
  const states = stateIds("task").filter((s) => s !== "done");
  const reasons = reasonIds("task");
  const inputs = fc.oneof(
    fc.constant({ to: "cancelled", reason: null } as const),
    fc.constant({ to: "waiting_approval", reason: null } as const),
    fc.constant({ to: "blocked", reason: "owner_input" } as const),
    fc.constant({ to: "running", reason: null } as const),
    fc.constant({ to: "failed", reason: "timeout" } as const),
    fc.constant(null),
    fc.record({ to: fc.constantFrom(...states), reason: fc.option(fc.constantFrom(...reasons)) }),
  );
  fc.assert(
    fc.property(fc.array(inputs, { minLength: 6, maxLength: 30 }), (events) => {
      let a = start;
      for (const event of events) {
        if (!event) {
          a = structuredClone(a);
          continue;
        }
        const { to, reason } = event;
        const allowed: readonly string[] = STATES.task.states[a.state].to;
        const valid: readonly string[] = STATES.task.states[to].reasons;
        const legal =
          allowed.includes(to) &&
          (reason === null ? valid.length === 0 || to === "awaiting_merge" : valid.includes(reason));
        let next;
        try {
          const id = a.generation + 1;
          const attemptId: AttemptId = `attempt_${id}`,
            laneId: LaneId = `lane_${id}`;
          next = to === "queued" ? replaceAttempt(a, attemptId, laneId) : move(a, to, reason);
        } catch (e) {
          if (!(e instanceof RangeError) || legal) throw e;
          continue;
        }
        if (!allowed.includes(next.state) || (next.reason !== null && !valid.includes(next.reason))) return false;
        if (next.generation !== a.generation + Number(to === "queued")) return false;
        a = next;
      }
      return true;
    }),
    { numRuns: 10000, seed: 813 },
  );
});
