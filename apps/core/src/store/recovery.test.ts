import { describe, expect, test } from "bun:test";

import { fakePorts, type FakePorts } from "../kernel/fakes.ts";
import { RECOVERY_STEPS, runRecovery, startStore, type RecoveryStep } from "./recovery.ts";
import { Store } from "./store.ts";
import { commitWrites, effect, enqueue, fixtureRegistry, FX, query, tempDb, type Fixture } from "./testing/fixture.ts";
import { OutboxWorker } from "./worker.ts";

/** A database left by a crashed process: a claimed row, in-flight rows of each class, an overdue timer, a held lease. */
async function crashedState(seed: number): Promise<{ path: string; ports: FakePorts }> {
  const ports = fakePorts(seed);
  const path = tempDb();
  const store = await startStore({ path, registry: fixtureRegistry().registry, ports });
  const claimed = await enqueue(store, effect(FX.once, "claimed"));
  await store.outbox.claim(claimed, "dead", 60_000);
  for (const type of [FX.once, FX.idempotent, FX.probeable]) {
    const id = await enqueue(store, effect(type, `in-flight-${type}`));
    await store.outbox.markInFlight(id, (await store.outbox.claim(id, "dead", 60_000)) ?? 0, "dead");
  }
  await enqueue(store, effect(FX.once, "pending"));
  await commitWrites(store, {
    timers: [{ op: "arm", id: "timer_a", kind: "fixture", subject: "s", dueAt: ports.clock.wallMs() + 1_000 }],
    leases: [{ op: "acquire", name: "final:/repo", holder: "dead", ttlMs: 3_600_000 }],
  });
  store.close();
  ports.time.jumpWall(10_000);
  return { path, ports };
}

async function recoverAndDrain(
  path: string,
  ports: FakePorts,
  fixture: Fixture,
  afterStep?: (step: RecoveryStep) => void,
) {
  const store = Store.open({ path, registry: fixture.registry, ports });
  try {
    await runRecovery(store, afterStep === undefined ? {} : { afterStep });
  } catch (error) {
    store.close();
    throw error;
  }
  const worker = new OutboxWorker(store, { id: "w1" });
  worker.start();
  ports.time.advance(0);
  await store.settled();
  await worker.idle();
  return store;
}

const endState = (path: string) => ({
  outbox: query(
    path,
    "SELECT dedupe_key, status, phase, claim_epoch, attempts, reason FROM outbox ORDER BY created_seq",
  ),
  timers: query(path, "SELECT id, armed, fired FROM timers"),
  leases: query(path, "SELECT name, holder, epoch FROM leases"),
});

describe("restart recovery", () => {
  test("steps run in order under one boot id and module hooks run in their declared order", async () => {
    const fixture = fixtureRegistry();
    const seen: string[] = [];
    fixture.registry.registerRecoveryHook("dispatch", 20, ({ bootId }) => void seen.push(`dispatch:${bootId}`));
    fixture.registry.registerRecoveryHook("lanes", 10, ({ bootId }) => void seen.push(`lanes:${bootId}`));
    fixture.registry.registerRecoveryHook("authz", 10, ({ bootId }) => void seen.push(`authz:${bootId}`));
    const steps: string[] = [];
    const { path, ports } = await crashedState(5);
    const store = await recoverAndDrain(path, ports, fixture, (step) => steps.push(step));
    const bootId = store.bootId ?? "";
    expect(steps).toEqual([...RECOVERY_STEPS]);
    expect(seen).toEqual([`authz:${bootId}`, `lanes:${bootId}`, `dispatch:${bootId}`]);
    expect(
      query(
        path,
        "SELECT entity_id FROM audit WHERE entity = 'store' AND to_state = 'booted' ORDER BY seq DESC LIMIT 1",
      ),
    ).toEqual([{ entity_id: bootId }]);
  });

  test("the crash table end states: claimed -> pending, in_flight by class, overdue timer fired once, lease expired", async () => {
    const fixture = fixtureRegistry();
    const { path, ports } = await crashedState(6);
    await recoverAndDrain(path, ports, fixture);
    expect(endState(path).outbox.map((row) => [row["dedupe_key"], row["status"]])).toEqual([
      ["claimed", "done"],
      [`in-flight-${FX.once}`, "unknown"],
      [`in-flight-${FX.idempotent}`, "done"],
      [`in-flight-${FX.probeable}`, "done"],
      ["pending", "done"],
    ]);
    expect(fixture.log.map((execution) => execution.dedupeKey).toSorted()).toEqual([
      "claimed",
      `in-flight-${FX.idempotent}`,
      "pending",
    ]);
    expect(endState(path).timers).toEqual([{ id: "timer_a", armed: 0, fired: 1 }]);
    expect(endState(path).leases).toEqual([{ name: "final:/repo", holder: null, epoch: 2 }]);
  });

  test.each(RECOVERY_STEPS.filter((step) => step !== "module_hooks"))(
    "recovery interrupted after %s and run again reaches the uninterrupted end state, executing nothing twice",
    async (interruptAfter) => {
      const clean = await crashedState(9);
      const cleanFixture = fixtureRegistry();
      await recoverAndDrain(clean.path, clean.ports, cleanFixture);

      const interrupted = await crashedState(9);
      const fixture = fixtureRegistry();
      const crash = (step: RecoveryStep) => {
        if (step === interruptAfter) throw new Error(`crash after ${step}`);
      };
      let crashed: unknown;
      try {
        await recoverAndDrain(interrupted.path, interrupted.ports, fixture, crash);
      } catch (error) {
        crashed = error;
      }
      expect(String(crashed)).toContain(`crash after ${interruptAfter}`);
      await recoverAndDrain(interrupted.path, interrupted.ports, fixture);
      expect(endState(interrupted.path)).toEqual(endState(clean.path));
      expect(fixture.log.map((execution) => execution.dedupeKey).toSorted()).toEqual(
        cleanFixture.log.map((execution) => execution.dedupeKey).toSorted(),
      );
    },
  );
});
