// Worker lifecycle: a stopped worker claims and executes nothing; a failing drain never hangs
// idle() or escapes as an unhandled rejection; concurrent probes of one row count once.
import { expect, test } from "bun:test";

import { sqliteError } from "./testing/busy.ts";
import { effect, enqueue, fakeStore, FX } from "./testing/fixture.ts";
import { OutboxWorker } from "./worker.ts";

test("a worker stopped before its queued wake runs claims and executes nothing", async () => {
  const { store, log } = fakeStore();
  const id = await enqueue(store, effect(FX.once, "turn"));
  const worker = new OutboxWorker(store, { id: "w1" });
  worker.start();
  worker.stop();
  await worker.idle();
  expect(log).toEqual([]);
  expect(store.outbox.row(id)?.status).toBe("pending");
});

test("a drain whose lease expiry fails settles idle() and reports no stray failure", async () => {
  let failNext = false;
  const { store, ports } = fakeStore(1, {
    hooks: {
      beforeBegin: () => {
        if (!failNext) return;
        failNext = false;
        throw sqliteError("SQLITE_IOERR", "disk I/O error");
      },
    },
  });
  const id = await enqueue(store, effect(FX.once, "turn"));
  await store.outbox.claim(id, "dead", 1_000);
  ports.time.advance(1_001);
  const worker = new OutboxWorker(store, { id: "w1" });
  failNext = true;
  worker.start();
  await worker.idle();
  expect(store.health).toBe("read_only");
  expect(worker.failures).toEqual([]);
});
