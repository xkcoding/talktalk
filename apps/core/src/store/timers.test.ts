import { describe, expect, test } from "bun:test";

import { drive } from "../kernel/fakes.ts";
import { runRecovery } from "./recovery.ts";
import { Store } from "./store.ts";
import { commitWrites, count, createTask, fakeStore } from "./testing/fixture.ts";
import { timerCommandId } from "./timers.ts";

const fired = (path: string) => count(path, "audit", "decider = 'rule:fixture.timer'");

describe("durable timers (INV-STORE-011)", () => {
  test("INV-STORE-011: a timer armed for 30 s has not fired at 29 s and fires exactly once at 30 s", async () => {
    const { store, ports, path } = fakeStore();
    await commitWrites(store, {
      timers: [
        { op: "arm", id: "timer_a", kind: "fixture", subject: "approval_1", dueAt: ports.clock.wallMs() + 30_000 },
      ],
    });
    ports.time.advance(29_000);
    await store.settled();
    expect(fired(path)).toBe(0);
    ports.time.advance(1_000);
    await store.settled();
    expect(fired(path)).toBe(1);
    ports.time.advance(60_000);
    await store.settled();
    expect(fired(path)).toBe(1);
    expect(count(path, "receipts", "command_id = ? AND name = 'timer.fired'", timerCommandId("timer_a", 1))).toBe(1);
  });

  test("INV-STORE-011: a timer due during downtime fires once at start, and not again on the next start", async () => {
    const { store, ports, path, registry } = fakeStore();
    await commitWrites(store, {
      timers: [
        { op: "arm", id: "timer_a", kind: "fixture", subject: "approval_1", dueAt: ports.clock.wallMs() + 60_000 },
      ],
    });
    store.close();
    ports.time.jumpWall(6 * 60_000);
    for (let boot = 0; boot < 2; boot += 1) {
      const restarted = Store.open({ path, registry, ports });
      await runRecovery(restarted);
      await drive(ports.time, restarted.settled());
      ports.time.advance(0);
      await restarted.settled();
      restarted.close();
    }
    expect(fired(path)).toBe(1);
    expect(count(path, "timers", "id = 'timer_a' AND fired = 1 AND armed = 0")).toBe(1);
  });

  test("INV-STORE-011: a timer disarmed in the transaction that resolved its subject never fires", async () => {
    const { store, ports, path } = fakeStore();
    await commitWrites(store, {
      ...createTask("task_a"),
      timers: [{ op: "arm", id: "timer_a", kind: "fixture", subject: "task_a", dueAt: ports.clock.wallMs() + 10_000 }],
    });
    await commitWrites(store, {
      changes: [
        {
          op: "update",
          entity: "task",
          id: "task_a",
          expectedVersion: 1,
          state: "running",
          decider: "rule:test.start",
        },
      ],
      timers: [{ op: "disarm", id: "timer_a" }],
    });
    ports.time.advance(20_000);
    await store.settled();
    expect(count(path, "receipts", "name = 'timer.fired'")).toBe(0);
    expect(fired(path)).toBe(0);
  });

  test("a fired timer id cannot be armed again", async () => {
    const { store, ports } = fakeStore();
    const arm = { op: "arm", id: "timer_a", kind: "fixture", subject: "s", dueAt: ports.clock.wallMs() } as const;
    await commitWrites(store, { timers: [arm] });
    ports.time.advance(0);
    await store.settled();
    const again = await commitWrites(store, { timers: [arm] });
    expect(again.ok ? undefined : again.error.code).toBe("conflict");
  });
});
