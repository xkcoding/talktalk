import { test, expect } from "bun:test";

import { stateIds } from "@talktalk/protocol";

import { cancelAttempt, nextGeneration } from "./owner-commands.ts";
import { initial, move } from "./task-machine.ts";
const first = initial("task_t", "attempt_a", "lane_l");
test("INV-DISPATCH-004 no automatic attempt or allocation on refusal", () => {
  for (const action of ["retry", "redispatch"] as const) {
    const previous =
      action === "retry" ? move(first, "failed", "tests") : move(first, "outcome_unknown", "setup_unconfirmed");
    const unexpected = (): never => {
      throw new Error("allocated on refusal: " + action);
    };
    expect(nextGeneration(previous, "agent", action, unexpected)).toMatchObject({ reject: { code: "not_permitted" } });
    expect(nextGeneration(first, "owner", action, unexpected)).toMatchObject({
      reject: { code: "invalid_transition" },
    });
    expect(
      nextGeneration(previous, "owner", action, () => ({ attemptId: "attempt_b", laneId: "lane_b" })),
    ).toMatchObject({
      attempt: { generation: 2, state: "queued", controlVersion: 3, attemptId: "attempt_b", laneId: "lane_b" },
    });
  }
});
test.each(stateIds("task"))("INV-DISPATCH-003 cancellation from %s", (state) => {
  const current = { ...first, state };
  expect(cancelAttempt(current, "module:timer")).toMatchObject({ reject: { code: "not_permitted" } });
  const allowed = ["queued", "running", "waiting_approval", "blocked", "verifying", "awaiting_review"].includes(state);
  expect(cancelAttempt(current, "owner")).toMatchObject(
    allowed ? { attempt: { state: "cancelled" } } : { reject: { details: { reason: "not_cancellable" } } },
  );
});
