import { expect, test } from "bun:test";

import { refuseMarkDone, type Completion } from "./done-guard.ts";
import { finish, initial, move } from "./task-machine.ts";

const candidate = {
  headSha: "a".repeat(40),
  candidateSha: "b".repeat(40),
  targetSha: "c".repeat(40),
  dirtyDigest: "sha256:" + "d".repeat(64),
};
const evidenceRef = "evidence_00000000000000000000000001";
const proof = {
  current: candidate,
  evidence: { candidate, evidenceRef, outcome: "pass" },
  acceptance: { by: "owner", candidate, evidenceRef },
  merge: { by: "verification", attemptId: "attempt_a", confirmed: true, candidate },
} satisfies Completion;
const verifying = move(move(initial("task_t", "attempt_a", "lane_l"), "running"), "verifying");
const finalizing = move(move(verifying, "awaiting_review"), "finalizing");

test("INV-DISPATCH-001 only finalizing with complete independent proof reaches done", () => {
  expect(finish(finalizing, proof)).toMatchObject({ state: "done", controlVersion: finalizing.controlVersion + 1 });
  expect(() => finish(verifying, proof)).toThrow();
  for (const absent of ["evidence", "acceptance", "merge"] as const) {
    const copy: Completion = { ...proof };
    delete copy[absent];
    expect(() => finish(finalizing, copy)).toThrow();
  }
  expect(() => finish(finalizing, { ...proof, evidence: { ...proof.evidence, outcome: "code_fail" } })).toThrow();
  expect(() => finish(finalizing, { ...proof, merge: { ...proof.merge, confirmed: false } })).toThrow();
  expect(() => finish(finalizing, { ...proof, merge: { ...proof.merge, attemptId: "attempt_old" } })).toThrow();
});
test("INV-DISPATCH-001 stale fields, agent assertions and owner mark-result cannot substitute for proof", () => {
  for (const key of Object.keys(candidate)) {
    const changed = { ...candidate, [key]: key === "dirtyDigest" ? "sha256:" + "0".repeat(64) : "0".repeat(40) };
    expect(() => finish(finalizing, { ...proof, evidence: { ...proof.evidence, candidate: changed } })).toThrow();
  }
  const forged = { current: candidate, done: true, verified: true, accepted: true };
  expect(() => finish(finalizing, forged)).toThrow();
  expect(refuseMarkDone()).toMatchObject({ code: "invalid_transition", details: { reason: "done_requires_merge" } });
});
