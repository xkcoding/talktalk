import { expect, test } from "bun:test";

import { InjectedCrash } from "../store/testing/faults.ts";
import { count, exec } from "../store/testing/fixture.ts";
import { fixture } from "./fixture.ts";
import { decodeTask } from "./rows.ts";

test("INV-AUTHZ-003 every dispatch statement rolls back task, attempt, mandate and outbox together", async () => {
  let end = 0;
  for (let point = 0; point <= end + 1; point++) {
    let active = false,
      hit = false;
    const fault = () => {
      hit = true;
      throw new InjectedCrash();
    };
    const { store, path, start } = await fixture({
      afterStatement: (n) => {
        if (active) {
          if (!point) end = n;
          else if (point === n) fault();
        }
      },
      beforeCommit: () => {
        if (active && point === end + 1) fault();
      },
    });
    active = true;
    const result = await start();
    store.close();
    expect(result.ok).toBe(point === 0);
    expect(hit).toBe(point !== 0);
    for (const table of ["dispatch_tasks", "dispatch_attempt", "dispatch_binding", "outbox"])
      expect(count(path, table)).toBe(point === 0 ? 1 : 0);
    expect(count(path, "audit", "entity = ?", "mandate")).toBe(point === 0 ? 1 : 0);
  }
  expect(end).toBeGreaterThan(6);
});
test("INV-DISPATCH-008 transaction rechecks duplicates; INV-AUTHZ-003 corrupt mandate prevents execution", async () => {
  const { store, path, start } = await fixture();
  try {
    expect((await start()).ok).toBe(true);
    expect(await start()).toMatchObject({ ok: false, error: { details: { reason: "active_lane_exists" } } });
    const rows = store.snapshot(["tasks"]).rows;
    expect(rows).toHaveLength(1);
    expect(decodeTask(rows[0])).toMatchObject({ a: { state: "queued", generation: 1 }, mandate: { version: 1 } });
    const [effect] = store.outbox.rows();
    if (!effect) throw new Error("Missing worktree");
    exec(path, "UPDATE dispatch_tasks SET fields=json_remove(fields, '$.mandate')");
    const epoch = await store.outbox.claim(effect.id, "worker", 1000);
    expect(await store.outbox.markInFlight(effect.id, epoch ?? 0, "worker")).toEqual({
      ok: false,
      reason: "superseded",
    });
    expect(store.outbox.row(effect.id)?.reason).toBe("precondition_failed");
  } finally {
    store.close();
  }
});
