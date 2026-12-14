import { expect, test } from "bun:test";

import { drive } from "../kernel/fakes.ts";
import type { OutboxHook } from "./registry.ts";
import type { StoreHooks } from "./sql.ts";
import { sqliteError } from "./testing/busy.ts";
import { commitWrites, createTask, effect, fakeStore, fixtureRegistry } from "./testing/fixture.ts";

async function claimed(onInFlight: OutboxHook, hooks: StoreHooks = {}) {
  const fixture = fixtureRegistry();
  fixture.registry.registerEffect({ type: "fx.start", class: "once", deadlineMs: 1000, onInFlight });
  const { store, ports } = fakeStore(13, { fixture, hooks });
  await commitWrites(store, { ...createTask("task_existing"), effects: [effect("fx.start", "start")] });
  const row = store.outbox.claimable()[0];
  if (!row) throw new Error("Missing effect");
  const epoch = await store.outbox.claim(row.id, "w", 1000);
  return { store, id: row.id, gate: () => drive(ports.time, store.outbox.markInFlight(row.id, epoch ?? 0, "w")) };
}

for (const reason of ["hook_threw", "hook_refused"]) {
  test("INV-OUTBOX-004 send gate supersedes " + reason + " and stays writable", async () => {
    const { store, id, gate } = await claimed(() => {
      if (reason === "hook_threw") throw new Error("private detail");
      return createTask("task_existing");
    });
    try {
      expect(await gate()).toEqual({ ok: false, reason: "superseded" });
      expect(store.outbox.row(id)).toMatchObject({ status: "superseded", reason, attempts: 0 });
      expect(store.auditTrail("outbox", id).at(-1)).toMatchObject({ from: "claimed", to: "superseded", reason });
      expect(store.outbox.claimable()).toHaveLength(0);
      expect((await commitWrites(store, createTask("task_later"))).ok).toBe(true);
    } finally {
      store.close();
    }
  });
}

test("INV-STORE-006 a busy send gate publishes only the retry after the fault point", async () => {
  const order: string[] = [];
  let calls = 0,
    busy = true;
  const { store, id, gate } = await claimed(() => createTask("task_try" + ++calls), {
    beforeCommit() {
      if (calls && busy) {
        busy = false;
        throw sqliteError("SQLITE_BUSY");
      }
    },
    afterCommit() {
      if (calls) order.push("committed");
    },
  });
  try {
    store.subscribe(["tasks"], (e) => {
      if (e.kind === "row") order.push(e.row.id + " " + store.outbox.row(id)?.status);
    });
    expect((await gate()).ok).toBe(true);
    expect(calls).toBe(2);
    expect(order).toEqual(["committed", "task_try2 in_flight"]);
    expect(store.snapshot(["tasks"]).rows.map((r) => r.id)).not.toContain("task_try1");
  } finally {
    store.close();
  }
});
