// Review finding 4 of store-observer-field-updates: the field comparison costs nothing when no
// observer is registered, and canonicalizes only the keys an update's patch touched.
import { afterEach, expect, spyOn, test } from "bun:test";

import type { TransitionObserver } from "./registry.ts";
import * as sql from "./sql.ts";
import { commitWrites, fakeStore, fixtureRegistry } from "./testing/fixture.ts";
import * as transitions from "./transitions.ts";
import type { JsonObject, Writes } from "./types.ts";

afterEach(() => {
  spyOn(transitions, "changedFields").mockRestore();
  spyOn(sql, "canonicalJson").mockRestore();
});

function storeWith(observers: [string, TransitionObserver][]) {
  const fixture = fixtureRegistry();
  for (const [name, observer] of observers) fixture.registry.registerTransitionObserver(name, observer);
  return fakeStore(1, { fixture }).store;
}

const insert = (fields: JsonObject): Writes => ({
  changes: [{ op: "insert", entity: "task", id: "task_a", state: "queued", fields, decider: "rule:test.create" }],
});
const patch = (expectedVersion: number, fields: JsonObject, state?: string): Writes => ({
  changes: [
    {
      op: "update",
      entity: "task",
      id: "task_a",
      expectedVersion,
      fields,
      ...(state === undefined ? {} : { state }),
      decider: "rule:test.update",
    },
  ],
});

/** About 1,000 nested values that no update below touches. */
const big: JsonObject = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, { a: i, b: [i, "x"] }]));

test("with no transition observer registered, updates never compare fields", async () => {
  const store = storeWith([]);
  await commitWrites(store, insert({ generation: 1, big }));
  const compare = spyOn(transitions, "changedFields");
  expect((await commitWrites(store, patch(1, { generation: 2 }))).ok).toBe(true);
  expect((await commitWrites(store, patch(2, {}, "running"))).ok).toBe(true);
  expect(compare).not.toHaveBeenCalled();
});

test("an update canonicalizes only the keys its patch touched, not unchanged large fields", async () => {
  const seen: (readonly string[])[] = [];
  const store = storeWith([["log", (_ctx, t) => void seen.push(t.fieldsChanged)]]);
  await commitWrites(store, insert({ generation: 1, big }));
  const canonical = spyOn(sql, "canonicalJson");
  expect((await commitWrites(store, patch(1, { generation: 2 }, "running"))).ok).toBe(true);
  expect(seen).toEqual([["big", "generation"], ["generation"]]);
  // The receipt digest canonicalizes the small command too; the 200 values of `big` must not be.
  expect(canonical.mock.calls.length).toBeLessThan(50);
});
