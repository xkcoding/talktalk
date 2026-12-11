// A hookless unknown must reach the owner even across a crash: the marker is persisted in the same
// transaction that makes the row unknown, listed by snapshot(["outbox"]), delivered to every
// observer when it registers (also after startStore) and after each commit, and cleared only by an
// explicit acknowledgement. Delivery is at-least-once and carries refs only, never payload values.
import { expect, test } from "bun:test";

import { fakePorts } from "../kernel/fakes.ts";
import { resultHandler } from "./outbox-rules.ts";
import { runRecovery } from "./recovery.ts";
import { Store } from "./store.ts";
import { planFor, spawnCrash } from "./testing/faults.ts";
import { effect, enqueue, fakeStore, fixtureRegistry, FX } from "./testing/fixture.ts";
import type { UnattendedUnknown } from "./types.ts";

test("INV-OUTBOX-002: killed right after the COMMIT that made a row hookless-unknown, the owner still learns of it", async () => {
  const plan = planFor("hookless_unknown_after_commit");
  expect(await spawnCrash(plan)).toEqual({ signal: "SIGKILL", stderr: "" });
  const fixture = fixtureRegistry();
  const store = Store.open({ path: plan.path, registry: fixture.registry, ports: fakePorts(99, Date.UTC(2030, 0, 1)) });
  await runRecovery(store);
  const expected: UnattendedUnknown = {
    id: plan.effectId,
    type: FX.unregistered,
    subject: "task_secretless",
    code: "no_hook",
  };
  expect(store.outbox.row(plan.effectId)?.status).toBe("unknown");
  expect(store.snapshot(["outbox"]).unattended).toEqual([expected]);
  const late: UnattendedUnknown[] = [];
  fixture.registry.registerUnknownFallback((unknown) => late.push(unknown));
  expect(late).toEqual([expected]);
  const outcome = await store.acknowledgeUnattended(store.ports.ids.id("cmd"), "module:attention", plan.effectId);
  expect(outcome.ok).toBe(true);
  expect(store.snapshot(["outbox"]).unattended).toEqual([]);
  const after: UnattendedUnknown[] = [];
  fixture.registry.registerUnknownFallback((unknown) => after.push(unknown));
  expect(after).toEqual([]);
});

test("an unacknowledged marker is delivered again after a restart (at-least-once), with refs only", async () => {
  const fixture = fixtureRegistry();
  const { store, path, ports } = fakeStore(1, { fixture });
  const seen: UnattendedUnknown[] = [];
  fixture.registry.registerUnknownFallback((unknown) => seen.push(unknown));
  const id = await enqueue(store, {
    ...effect(FX.unregistered, "turn"),
    payload: { token: "payload-value-never-delivered" },
  });
  await store.outbox.markInFlight(id, (await store.outbox.claim(id, "w", 60_000)) ?? 0, "w");
  const args = { outboxId: id, claimEpoch: 1, result: { kind: "ambiguous" as const } };
  await store.commitInternal(
    { commandId: ports.ids.id("cmd"), name: "effect.ambiguous", args, actor: "code:test" },
    resultHandler(store.registry, args),
  );
  expect(seen).toEqual([{ id, type: FX.unregistered, subject: null, code: "no_hook" }]);
  store.close();
  const restarted = Store.open({ path, registry: fixture.registry, ports });
  await runRecovery(restarted);
  expect(seen).toHaveLength(2);
  expect(seen[1]).toEqual(seen[0]);
  expect(JSON.stringify(seen).includes("payload-value-never-delivered")).toBe(false);
});
