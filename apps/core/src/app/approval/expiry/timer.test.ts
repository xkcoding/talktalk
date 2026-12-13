import { test, expect } from "bun:test";

import { startStore } from "../../../store/recovery.ts";
import { count } from "../../../store/testing/fixture.ts";
import { ask, effects } from "../testing/actions.ts";
import { fixture, origin, apply } from "../testing/fixture.ts";
import { flight } from "../testing/journal.ts";
import { choose, items } from "../testing/owner.ts";
async function timed() {
  const h = await fixture();
  await apply(h.store, () => ({
    changes: [
      {
        op: "update",
        entity: "task",
        id: origin.taskId,
        expectedVersion: 1,
        fields: { approvalTtlMs: 2000 },
        decider: "owner",
      },
    ],
  }));
  await ask(h.store);
  return h;
}
test("INV-APPROVAL-005: restart re-arms the original deadline and sends one decline", async () => {
  const h = await timed();
  expect(count(h.path, "timers", "armed=1")).toBe(1);
  h.ports.time.advance(1200);
  h.store.close();
  const store = await startStore(h);
  h.ports.time.advance(799);
  await store.settled();
  expect(items(store)[0]?.state).toBe("open");
  h.ports.time.advance(1);
  await store.settled();
  h.ports.time.advance(2000);
  await store.settled();
  expect(store.snapshot(["approvals"]).rows).toMatchObject([{ state: "expired", reason: "timeout" }]);
  expect(items(store)[0]?.state).toBe("superseded");
  expect((await choose(store, "allow_once")).ok).toBe(false);
  const queued = effects({ store, path: h.path });
  expect(queued).toMatchObject([{ payload: { answer: { decision: "decline" } } }]);
  expect((await flight(store, queued[0])).ok).toBe(true);
  expect(count(h.path, "timers", "fired=1")).toBe(1);
  store.close();
});
test("INV-APPROVAL-005: answer disarms the timer, including during downtime", async () => {
  const h = await timed();
  await choose(h.store, "allow_once");
  h.store.close();
  h.ports.time.advance(3000);
  const store = await startStore(h);
  h.ports.time.advance(0);
  await store.settled();
  expect(effects({ store, path: h.path })).toMatchObject([{ payload: { answer: { decision: "accept" } } }]);
  expect(count(h.path, "timers", "fired=1")).toBe(0);
  store.close();
});
