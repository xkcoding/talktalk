import { test, expect } from "bun:test";

import { OutboxWorker } from "../../../store/worker.ts";
import { ask, effects } from "../testing/actions.ts";
import { fixture, origin, opened } from "../testing/fixture.ts";
import { choose, network, items } from "../testing/owner.ts";
test("INV-APPROVAL-001: newer request re-points the existing item and notification", async () => {
  const h = await fixture(),
    s = h.store;
  await ask(s);
  const first = items(s)[0];
  await ask(s, "git push origin new", { ...opened(42), itemId: "item_41" });
  expect(items(s)).toMatchObject([{ id: first?.id, dedupeKey: "approval:" + opened(42).requestKey }]);
  expect(s.snapshot(["notification_candidates"]).records).toHaveLength(1);
  expect(s.snapshot(["approvals"]).rows.some((a) => a.reason === "newer")).toBe(true);
  expect((await choose(s, "deny", opened(42).requestKey)).ok).toBe(true);
  expect(effects(h)).toMatchObject([{ payload: { answer: { requestKey: opened(42).requestKey } } }]);
  s.close();
});
test.each(["auto", "owner"])(
  "INV-APPROVAL-002: re-decide stale %s intent once on mandate-only supersession",
  async (mode) => {
    const calls: string[] = [];
    const h = await fixture(() => ({
      identity: origin,
      snapshot() {
        throw Error();
      },
      async respond(answer, ctx) {
        calls.push(answer.requestKey);
        return { ok: true, value: { outboxId: ctx.outboxId, delivery: "accepted_locally" } };
      },
    }));
    const s = h.store;
    await ask(s, mode === "auto" ? "pwd" : "git push");
    if (mode === "owner") await choose(s, "deny");
    await network(s, 42);
    await choose(s, "allow_for_task", opened(42).requestKey);
    const worker = new OutboxWorker(s, { id: "worker" });
    for (let i = 0; i < 4; i++) {
      await worker.drain();
      await worker.idle();
    }
    expect(worker.failures).toEqual([]);
    expect(calls).toEqual([opened(42).requestKey, opened().requestKey]);
    expect(effects(h).map((row) => row.status)).toEqual(["superseded", "done", "done"]);
    s.close();
  },
);
