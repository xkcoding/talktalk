import { expect, test } from "bun:test";

import * as fc from "fast-check";

import { needsYouCount, subscribeNeedsYou } from "./count.ts";
import { enter, move, observedFixture } from "./testing/observed.ts";

// 100 total randomized sequences, batched to keep SQLite setup below each test's deadline.
test.each([203, 204, 205, 206])(
  "INV-ATTN-001: count topic equals open items, 25 of 100 sequences (seed=%s)",
  async (seed) => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), async (operations) => {
        const store = observedFixture({ volatileForTests: true }).open();
        let latest = -1;
        const close = subscribeNeedsYou(store, (view) => {
          latest = view.counter.value;
        });
        const open: string[] = [];
        for (const add of operations) {
          if (add || open.length === 0) {
            const id = store.ports.ids.id("question");
            expect((await enter(store, "question", id, "pending")).ok).toBe(true);
            open.push(id);
          } else {
            const id = open.shift();
            if (!id) throw new Error("missing id");
            expect((await move(store, "question", id, "superseded", "cleared")).ok).toBe(true);
          }
          expect(latest).toBe(open.length);
          expect(needsYouCount(store).counter.value).toBe(open.length);
        }
        close();
        store.close();
      }),
      { seed, numRuns: 25 },
    );
  },
);

test("INV-ATTN-001: 120 open items produce raw count 120 and badge 99+; failed tasks do not count", async () => {
  const store = observedFixture({ volatileForTests: true }).open();
  for (let n = 0; n < 120; n += 1) await enter(store, "question", store.ports.ids.id("question"), "pending");
  await enter(store, "task", "task_failed", "failed", {}, "tests");
  expect(needsYouCount(store)).toMatchObject({ counter: { value: 120 }, badge: "99+" });
  store.close();
});
