import { expect, test } from "bun:test";

import { fixRoundsExhausted, repair } from "./fix-rounds.ts";
import { initial, move } from "./task-machine.ts";
const first = move(move(initial("task_t", "attempt_a", "lane_l"), "running"), "verifying");
const review = move(first, "awaiting_review");
const accepted = move(review, "finalizing");
test.each([0, 1, 2, 5])("INV-DISPATCH-006 cap %i survives persisted attempts", (max) => {
  let a = first;
  for (let i = 0; i < Math.min(max, 2); i++) {
    const result = repair(a, "code_fail", max, true);
    expect(result.turn).toBe("fix");
    expect(result.attempt.fixRounds).toBe(i + 1);
    a = move(JSON.parse(JSON.stringify(result.attempt)), "verifying");
  }
  expect(repair(a, "code_fail", max, true)).toMatchObject({
    attempt: { state: "failed", reason: "tests" },
    turn: null,
  });
});
test("INV-DISPATCH-006 rebase shares the counter, send-back does not consume it", () => {
  const conflict = move(accepted, "blocked", "merge_conflict");
  const fixed = repair(conflict, "rebase", 1, true);
  expect(fixed.attempt.fixRounds).toBe(1);
  expect(repair(move(fixed.attempt, "verifying"), "code_fail", 1, true).turn).toBeNull();
  expect(repair(review, "sendBack", 0, true)).toMatchObject({ turn: "owner", attempt: { fixRounds: 0 } });
  expect(repair(accepted, "reverifyFailed", 2, true)).toMatchObject({ turn: null, attempt: { reason: "tests" } });
  expect(repair(first, "code_fail", 2, false)).toMatchObject({ turn: null, attempt: { reason: "agent_exit" } });
});

test.each([5, 2, 1, 0, Number.NaN])("INV-DISPATCH-006 conflict scheduling agrees with repair at max %i", (max) => {
  const blocked = move(accepted, "blocked", "merge_conflict");
  for (const used of [0, 1, 2]) {
    const decision = repair({ ...blocked, fixRounds: used }, "rebase", max, true);
    const exhausted = used >= (Number.isNaN(max) ? 0 : Math.min(2, max));
    expect(fixRoundsExhausted(used, max)).toBe(exhausted);
    expect(decision.turn).toBe(exhausted ? null : "fix");
  }
});
