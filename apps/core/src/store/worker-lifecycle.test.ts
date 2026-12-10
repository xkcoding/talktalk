// Worker lifecycle: a stopped worker claims and executes nothing; a failing drain never hangs
// idle() or escapes as an unhandled rejection; concurrent probes of one row count once.
import { expect, test } from "bun:test";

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
