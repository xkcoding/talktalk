import { expect, test } from "bun:test";

import { ENTITY_IDS, isTerminal, stateSpec, statesOf, transition } from "../src/index.ts";

const guard = (entity: string, from: string, to: string) => transition(entity, "x_1", from, to);
const listed = (entity: string, from: string): readonly string[] => stateSpec(entity, from)?.to ?? [];

test("INV-PROTOCOL-003 guard accepts exactly the listed pairs", () => {
  let accepted = 0;
  let rejected = 0;
  for (const entity of ENTITY_IDS) {
    const states = statesOf(entity);
    for (const from of states) {
      for (const to of states) {
        const expected = from !== to && listed(entity, from).includes(to);
        expect({ entity, from, to, ok: guard(entity, from, to).ok }).toEqual({ entity, from, to, ok: expected });
        if (expected) accepted += 1;
        else rejected += 1;
      }
    }
  }
  const total = ENTITY_IDS.reduce((n, entity) => n + statesOf(entity).length ** 2, 0);
  expect(accepted + rejected).toBe(total);
  expect(accepted).toBe(ENTITY_IDS.reduce((n, e) => n + statesOf(e).reduce((m, s) => m + listed(e, s).length, 0), 0));
});

test("listed change accepted: task verifying -> running", () => {
  expect(transition("task", "task_1", "verifying", "running")).toEqual({ ok: true });
});

test("unlisted change rejected with invalid_transition naming entity, id, from and to", () => {
  const result = transition("task", "task_1", "running", "done");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe("invalid_transition");
  expect(result.error.retryable).toBe(false);
  expect(result.error.details).toEqual({ entity: "task", id: "task_1", from: "running", to: "done" });
});

test.each([
  ["task", "nope", "running"],
  ["task", "running", "nope"],
  ["task", "done", "running"],
  ["question", "answered", "sending"],
] as const)("rejects %s: %s -> %s (unknown or terminal)", (entity, from, to) => {
  expect(guard(entity, from, to).ok).toBe(false);
});

test("terminal states are exactly the states without targets", () => {
  for (const entity of ENTITY_IDS) {
    for (const state of statesOf(entity)) {
      expect(isTerminal(entity, state)).toBe(listed(entity, state).length === 0);
    }
  }
  expect(isTerminal("task", "done")).toBe(true);
  expect(isTerminal("task", "failed")).toBe(false);
});
