import { describe, expect, test } from "bun:test";

import { ENTITY_IDS, PREDICATE_IDS, notifies, notifyRule, offersFor, statesOf, tierOf } from "../src/index.ts";

const rule = notifyRule;

test("notify-always states of task, approval, credential, question", () => {
  const always = (["task", "approval", "credential", "question"] as const).flatMap((entity) =>
    statesOf(entity)
      .filter((state) => rule(entity, state) === "always")
      .map((state) => `${entity}.${state}`),
  );
  expect(new Set(always)).toEqual(
    new Set([
      "task.waiting_approval",
      "task.awaiting_review",
      "task.done",
      "task.failed",
      "task.outcome_unknown",
      "approval.pending",
      "approval.delivery_failed",
      "credential.invalid",
      "question.pending",
      "question.delivery_failed",
    ]),
  );
});

test("conditional states are exactly task.blocked and task.awaiting_merge", () => {
  const conditional = ENTITY_IDS.flatMap((entity) =>
    statesOf(entity)
      .filter((state) => typeof rule(entity, state) === "object")
      .map((state) => `${entity}.${state}`),
  );
  expect(conditional).toEqual(["task.blocked", "task.awaiting_merge"]);
});

describe("task.blocked notifies by reason", () => {
  test.each([
    ["dependency", false],
    ["owner_input", true],
    ["merge_conflict", true],
    ["remote_diverged", true],
  ] as const)("%s -> %p", (reason, expected) => {
    expect(notifies("task", "blocked", { reason })).toBe(expected);
  });

  test("no reason -> false", () => {
    expect(notifies("task", "blocked")).toBe(false);
  });
});

test("predicate id registry", () => {
  expect(PREDICATE_IDS).toEqual(["ci_green"]);
});

describe("task.awaiting_merge notifies on CI outcome only", () => {
  test.each([
    ["CI pending, no reason", {}, false],
    ["CI green", { holds: new Set(["ci_green"] as const) }, true],
    ["reason ci_failed", { reason: "ci_failed" }, true],
  ] as const)("%s", (_name, context, expected) => {
    expect(notifies("task", "awaiting_merge", context)).toBe(expected);
  });
});

test("never and always ignore context", () => {
  expect(notifies("task", "running", { reason: "owner_input", holds: new Set(["ci_green"] as const) })).toBe(false);
  expect(notifies("task", "done")).toBe(true);
});

describe("offers by tier", () => {
  test.each([
    [["scope"], 1, ["allow_once", "allow_for_task", "deny"]],
    [["external"], 2, ["allow_once", "allow_for_task", "deny"]],
    [["external", "credential"], 3, ["allow_once", "deny"]],
    [["trust_config"], 3, ["allow_once", "deny"]],
    [["irreversible", "scope"], 3, ["allow_once", "deny"]],
  ] as const)("%p -> tier %d", (risks, tier, offers) => {
    expect(tierOf(risks)).toBe(tier);
    expect(offersFor(risks)).toEqual(offers);
  });
});
