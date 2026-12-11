import { expect, test } from "bun:test";

import { count } from "../store/testing/fixture.ts";
import { enter, observedFixture } from "./testing/observed.ts";

test("INV-ATTN-003 INV-STORE-001: every statement fault rolls back origin, item, candidate, audit and receipt", async () => {
  let enabled = false,
    statements = 0;
  const baseline = observedFixture({
    afterStatement: (n) => {
      if (enabled) statements = n;
    },
  });
  const healthy = baseline.open();
  enabled = true;
  expect((await enter(healthy, "task", "task_atomic", "waiting_approval")).ok).toBe(true);
  expect(healthy.snapshot(["attention"]).records).toHaveLength(1);
  expect(healthy.snapshot(["notification_candidates"]).records).toHaveLength(1);
  healthy.close();
  expect(statements).toBeGreaterThan(5);
  for (let stop = 1; stop <= statements + 1; stop += 1) {
    let armed = false;
    const fixture = observedFixture({
      afterStatement: (n) => {
        if (armed && n === stop) throw new Error("injected statement failure");
      },
      beforeCommit: () => {
        if (armed && stop === statements + 1) throw new Error("injected pre-commit failure");
      },
    });
    const store = fixture.open();
    armed = true;
    let published = 0;
    store.subscribe(["tasks", "attention", "notification_candidates"], () => {
      published += 1;
    });
    expect((await enter(store, "task", "task_atomic", "waiting_approval")).ok).toBe(false);
    const snapshot = store.snapshot(["tasks", "attention", "notification_candidates"]);
    expect([snapshot.rows.length, snapshot.records.length, snapshot.seq, published]).toEqual([0, 0, 0, 0]);
    expect(count(fixture.path, "receipts")).toBe(0);
    store.close();
  }
});
