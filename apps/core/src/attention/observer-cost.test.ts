import { expect, test } from "bun:test";

import type { Transition } from "../store/registry.ts";
import type { ReadContext } from "../store/types.ts";
import { enter, observedFixture } from "./testing/observed.ts";

// Count rows returned by the real transaction context, not only write statements.
async function measure(unrelated: boolean, history: number) {
  const fixture = observedFixture({ volatileForTests: true }),
    store = fixture.open();
  for (let n = 0; n < history; n += 1) await enter(store, "question", `question_cost_${n}`, "pending");
  const observer = fixture.registry.transitionObservers().find((entry) => entry.name === "attention");
  if (!observer) throw new Error("missing observer");
  let calls = 0,
    rows = 0;
  await store.transact("test.cost", "code:test", (_scope, ctx) => {
    const counted: ReadContext = {
      ...ctx,
      get: (entity, id) => {
        calls += 1;
        const row = ctx.get(entity, id);
        rows += row ? 1 : 0;
        return row;
      },
      record: (kind, id) => {
        calls += 1;
        const row = ctx.record(kind, id);
        rows += row ? 1 : 0;
        return row;
      },
      list: (entity) => {
        calls += 1;
        const found = ctx.list(entity);
        rows += found.length;
        return found;
      },
      records: (kind) => {
        calls += 1;
        const found = ctx.records(kind);
        rows += found.length;
        return found;
      },
    };
    const transition: Transition = unrelated
      ? {
          entity: "bot",
          id: "bot_irrelevant",
          from: "idle",
          to: "streaming",
          fromReason: null,
          reason: null,
          version: 2,
          decider: "code:test",
          fieldsChanged: [],
        }
      : {
          entity: "question",
          id: "question_cost_0",
          from: null,
          to: "pending",
          fromReason: null,
          reason: null,
          version: 1,
          decider: "code:test",
          fieldsChanged: [],
        };
    observer.fn(counted, transition);
    return { value: null };
  });
  store.close();
  return { calls, rows };
}
test("unrelated registry transitions perform no attention reads", async () => {
  expect(await measure(true, 40)).toEqual({ calls: 0, rows: 0 });

  const small = await measure(false, 1),
    large = await measure(false, 40);
  // Diagnostic only: this is not a bounded-read acceptance claim (task 5.6 remains open).
  console.log("Observer read diagnostic", { small, large });
});
