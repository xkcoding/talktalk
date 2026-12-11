// Durable timers under a failing or busy writer (INV-STORE-011): a timer due while the store cannot
// write fires once the store writes again; a firing that loses a race with a disarm never suppresses
// a later re-arm of the same id; a firing never happens before the timer's (re-armed) due time.
import { describe, expect, test } from "bun:test";

import { drive } from "../kernel/fakes.ts";
import type { StoreHooks } from "./sql.ts";
import { sqliteError } from "./testing/busy.ts";
import { commitWrites, count, effect, enqueue, fakeStore, FX } from "./testing/fixture.ts";
import type { TimerOp } from "./types.ts";
import { OutboxWorker } from "./worker.ts";

const fired = (path: string) => count(path, "audit", "decider = 'rule:fixture.timer'");
const arm = (dueAt: number): TimerOp => ({ op: "arm", id: "timer_a", kind: "fixture", subject: "approval_1", dueAt });

function failing() {
  const control = { busyOnce: false, ioerr: false };
  const hooks: StoreHooks = {
    beforeBegin: () => {
      if (control.busyOnce) {
        control.busyOnce = false;
        throw sqliteError("SQLITE_BUSY");
      }
    },
    afterStatement: () => {
      if (control.ioerr) throw sqliteError("SQLITE_IOERR", "disk I/O error");
    },
  };
  return { control, ...fakeStore(1, { hooks }) };
}

describe("timers when the writer fails", () => {
  test("INV-STORE-011: a timer due while the store is read-only fires after the owner leaves read-only mode", async () => {
    const { store, ports, path, control } = failing();
    await commitWrites(store, { timers: [arm(ports.clock.wallMs() + 10_000)] });
    control.ioerr = true;
    ports.time.advance(10_000);
    await store.settled();
    expect(store.health).toBe("read_only");
    control.ioerr = false;
    store.leaveReadOnly("owner");
    ports.time.advance(0);
    await store.settled();
    expect(fired(path)).toBe(1);
  });

  test("leaving read-only mode wakes the outbox workers", async () => {
    const { store, path, control, log } = failing();
    const id = await enqueue(store, effect(FX.once, "turn"));
    control.ioerr = true;
    await commitWrites(store, {});
    control.ioerr = false;
    const worker = new OutboxWorker(store, { id: "w1" });
    worker.start();
    await worker.idle();
    expect(log).toEqual([]);
    store.leaveReadOnly("owner");
    await worker.idle();
    expect(store.outbox.row(id)?.status).toBe("done");
    expect(count(path, "outbox", "status = 'done'")).toBe(1);
  });

  test("INV-STORE-011: a firing that lost a race with a disarm does not suppress a later re-arm of the same id", async () => {
    const { store, ports, path, control } = failing();
    await commitWrites(store, { timers: [arm(ports.clock.wallMs() + 10_000)] });
    control.busyOnce = true;
    ports.time.advance(10_000); // the firing's first BEGIN is busy; it waits for its backoff
    await commitWrites(store, { timers: [{ op: "disarm", id: "timer_a" }] });
    await drive(ports.time, store.settled());
    expect(fired(path)).toBe(0);
    await commitWrites(store, { timers: [arm(ports.clock.wallMs() + 10_000)] });
    ports.time.advance(10_000);
    await store.settled();
    expect(fired(path)).toBe(1);
  });

  test("INV-STORE-011: a timer re-armed later while its firing waits on a busy writer fires at the new due time only", async () => {
    const { store, ports, path, control } = failing();
    await commitWrites(store, { timers: [arm(ports.clock.wallMs() + 10_000)] });
    control.busyOnce = true;
    ports.time.advance(10_000);
    await commitWrites(store, { timers: [arm(ports.clock.wallMs() + 60_000)] });
    await drive(ports.time, store.settled());
    expect(fired(path)).toBe(0);
    ports.time.advance(60_000);
    await store.settled();
    expect(fired(path)).toBe(1);
  });
});
