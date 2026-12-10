import { expect, test } from "bun:test";

import { CONTROL_STATES, SendPreconditions, bumpsControlVersion, statesOf } from "../src/index.ts";

const RK = "lane_01JF3Q5Z8X9T2W4V6R7S8M0N1P/1/n41";

test("controlVersion increases exactly on entering the control states", () => {
  expect(new Set(CONTROL_STATES)).toEqual(
    new Set(["cancelled", "queued", "verifying", "finalizing", "outcome_unknown", "done", "failed"]),
  );
  const bumping = statesOf("task").filter(bumpsControlVersion);
  expect(new Set(bumping)).toEqual(new Set(CONTROL_STATES));
  for (const state of ["running", "waiting_approval", "blocked", "awaiting_review", "awaiting_merge"]) {
    expect({ state, bumps: bumpsControlVersion(state) }).toEqual({ state, bumps: false });
  }
});

test("precondition fields", () => {
  const fieldNames = SendPreconditions.node.kind === "object" ? Object.keys(SendPreconditions.node.fields) : [];
  expect(new Set(fieldNames)).toEqual(
    new Set(["controlVersion", "attemptGeneration", "mandateVersion", "approvalState", "questionState", "requestKey"]),
  );
  expect(fieldNames).not.toContain("version");
});

test.each([
  [
    "approval answer",
    { controlVersion: 3, attemptGeneration: 1, mandateVersion: 2, approvalState: "sending", requestKey: RK },
  ],
  ["tt ask answer", { controlVersion: 3, attemptGeneration: 1, mandateVersion: 2, questionState: "sending" }],
  [
    "agent question answer",
    { controlVersion: 1, attemptGeneration: 2, mandateVersion: 0, questionState: "sending", requestKey: RK },
  ],
])("accepts %s preconditions", (_name, input) => {
  const decoded: unknown = SendPreconditions.decode(input);
  expect(decoded).toEqual({ ok: true, value: input });
});

test.each([
  ["controlVersion 0", { controlVersion: 0, attemptGeneration: 1, mandateVersion: 0 }],
  ["missing attemptGeneration", { controlVersion: 1, mandateVersion: 0 }],
  ["unknown approval state", { controlVersion: 1, attemptGeneration: 1, mandateVersion: 0, approvalState: "open" }],
  ["malformed requestKey", { controlVersion: 1, attemptGeneration: 1, mandateVersion: 0, requestKey: "lane_x/1/n1" }],
])("rejects %s", (_name, input) => {
  expect(SendPreconditions.decode(input).ok).toBe(false);
});

test("a task row version is not a precondition (dropped as unknown)", () => {
  const decoded = SendPreconditions.decode({ controlVersion: 1, attemptGeneration: 1, mandateVersion: 0, version: 9 });
  expect(decoded).toEqual({ ok: true, value: { controlVersion: 1, attemptGeneration: 1, mandateVersion: 0 } });
});
