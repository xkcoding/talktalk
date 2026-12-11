// A deadline takes effect even while the timed-out executor's promise never settles: the row's
// class rule (re-run, probe) must not wait for the hung call to return.
import { expect, test } from "bun:test";

import type { ExecutorResult, ProbeOutcome } from "./registry.ts";
import { DEADLINE_MS, effect, enqueue, fakeStore, fixtureRegistry, FX } from "./testing/fixture.ts";
import { OutboxWorker } from "./worker.ts";

const never = new Promise<never>(() => undefined);

test.each<[string, string, ProbeOutcome]>([
  ["idempotent (re-run)", FX.idempotent, { kind: "confirmed" }],
  ["probeable (probed)", FX.probeable, { kind: "confirmed", ref: "remote=abc" }],
])(
  "INV-OUTBOX-006: a hung %s executor past its deadline follows its class rule without waiting for it",
  async (_name, type, probe) => {
    const fixture = fixtureRegistry();
    let runs = 0;
    const started = Promise.withResolvers<void>();
    fixture.controls.outcome = async (): Promise<ExecutorResult> => {
      runs += 1;
      started.resolve();
      return runs === 1 ? never : { kind: "completed" };
    };
    fixture.controls.probe = () => probe;
    const { store, ports } = fakeStore(1, { fixture });
    const worker = new OutboxWorker(store, { id: "w1" });
    worker.start();
    const id = await enqueue(store, effect(type, "slow"));
    await started.promise;
    expect(store.outbox.row(id)?.status).toBe("in_flight");
    ports.time.advance(DEADLINE_MS);
    await worker.idle();
    expect(store.outbox.row(id)?.status).toBe("done");
  },
);
