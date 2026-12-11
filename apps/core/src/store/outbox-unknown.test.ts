import { describe, expect, test } from "bun:test";

import type { EffectId } from "@talktalk/protocol";

import { assertOutboxTransition, OUTBOX_TRANSITIONS } from "./outbox-states.ts";
import type { Store } from "./store.ts";
import { effect, enqueue, fakeStore, fixtureRegistry, FX, query } from "./testing/fixture.ts";
import { OutboxWorker } from "./worker.ts";

async function unknownRow(type: string = FX.once) {
  const fixture = fixtureRegistry();
  fixture.controls.outcome = () => ({ kind: "ambiguous" });
  fixture.controls.probe = () => ({ kind: "not_confirmed" });
  const opened = fakeStore(1, { fixture });
  const worker = new OutboxWorker(opened.store, { id: "w1" });
  worker.start();
  const id = await enqueue(opened.store, effect(type, "turn"));
  await worker.idle();
  expect(opened.store.outbox.row(id)?.status).toBe("unknown");
  return { ...opened, fixture, worker, id };
}

const audit = (path: string, id: EffectId) =>
  query(path, "SELECT to_state, decider, refs FROM audit WHERE entity_id = ? ORDER BY seq DESC LIMIT 1", id)[0];

const resolve = (store: Store, actor: string, id: EffectId, outcome: "done" | "failed") =>
  store.resolveEffect(store.ports.ids.id("cmd"), actor, id, outcome);

describe("unknown outcomes are never resent automatically (INV-OUTBOX-002)", () => {
  test("INV-OUTBOX-002: the outbox transition table has no way back from unknown to pending or claimed", () => {
    expect(OUTBOX_TRANSITIONS.unknown).toEqual(["done", "failed"]);
    expect(() => assertOutboxTransition("effect_x", "unknown", "pending")).toThrow();
    expect(() => assertOutboxTransition("effect_x", "unknown", "claimed")).toThrow();
  });

  test("INV-OUTBOX-002: a probe saying not_confirmed leaves the row unknown and invokes no executor", async () => {
    const { store, worker, log, id, ports } = await unknownRow(FX.probeable);
    const row = store.outbox.row(id);
    expect(row === undefined ? undefined : await worker.evaluateUnknown(row)).toEqual({ kind: "not_confirmed" });
    ports.time.advance(3_600_000);
    worker.wake();
    await worker.idle();
    expect(store.outbox.row(id)?.status).toBe("unknown");
    expect(log).toHaveLength(1);
  });

  test("INV-OUTBOX-002: a probe confirming the effect later resolves unknown to done", async () => {
    const { store, worker, fixture, id, path } = await unknownRow(FX.probeable);
    fixture.controls.probe = () => ({ kind: "confirmed", ref: "remote=abc" });
    const row = store.outbox.row(id);
    if (row !== undefined) await worker.evaluateUnknown(row);
    expect(store.outbox.row(id)?.status).toBe("done");
    expect(audit(path, id)).toMatchObject({ to_state: "done", decider: `probe:${FX.probeable}` });
  });

  test("INV-OUTBOX-002: a registered resolver's confirmed fact resolves unknown to done", async () => {
    const { store, id, path, log } = await unknownRow();
    const refused = await store.presentFact(store.ports.ids.id("cmd"), "code:lanes", id, { ackFor: "someone-else" });
    expect(refused.ok).toBe(false);
    const outcome = await store.presentFact(store.ports.ids.id("cmd"), "code:lanes", id, { ackFor: id });
    expect(outcome).toMatchObject({ ok: true, value: { status: "done" } });
    expect(audit(path, id)).toMatchObject({
      to_state: "done",
      decider: `resolver:${FX.once}`,
      refs: JSON.stringify({ type: FX.once, fact: `ack:${id}` }),
    });
    expect(log).toHaveLength(1);
  });

  test("INV-OUTBOX-002: the owner resolves unknown to failed and no executor is invoked", async () => {
    const { store, id, path, log, worker } = await unknownRow();
    expect(await resolve(store, "owner", id, "failed")).toMatchObject({ ok: true, value: { status: "failed" } });
    worker.wake();
    await worker.idle();
    expect(store.outbox.row(id)?.status).toBe("failed");
    expect(audit(path, id)).toMatchObject({ to_state: "failed", decider: "owner" });
    expect(log).toHaveLength(1);
  });

  test("INV-OUTBOX-002: effect.resolve from any actor but the owner is refused with not_permitted and audited", async () => {
    const { store, id, path } = await unknownRow();
    const outcome = await resolve(store, "code:agent", id, "done");
    expect(outcome.ok ? undefined : outcome.error.code).toBe("not_permitted");
    expect(store.outbox.row(id)?.status).toBe("unknown");
    expect(audit(path, id)).toMatchObject({ decider: "code:store.outbox.resolve_refused" });
    const again = await resolve(store, "owner", id, "done");
    expect(again.ok).toBe(true);
    const twice = await resolve(store, "owner", id, "failed");
    expect(twice.ok ? undefined : twice.error.code).toBe("invalid_transition");
  });

  test("an uncertain outcome goes to the owner: the module is notified and nothing re-runs it", async () => {
    const { store, id, path, ports, worker, log } = await unknownRow();
    expect(query(path, "SELECT decider FROM audit WHERE entity_id = ?", `unknown:${id}`)).toEqual([
      { decider: "rule:fixture.unknown" },
    ]);
    ports.time.advance(24 * 3_600_000);
    worker.wake();
    await worker.idle();
    expect(log).toHaveLength(1);
    expect(store.outbox.claimable()).toEqual([]);
  });
});
