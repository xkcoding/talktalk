import { describe, expect, test } from "bun:test";

import { runRecovery } from "./recovery.ts";
import { Store } from "./store.ts";
import { commitWrites, count, fakeStore } from "./testing/fixture.ts";
import type { LeaseOp } from "./types.ts";

const NAME = "final:/repo/.git";
const acquire = (holder: string, ttlMs = 30_000): LeaseOp => ({ op: "acquire", name: NAME, holder, ttlMs });
const release = (epoch: number): LeaseOp => ({ op: "release", name: NAME, epoch });

describe("named database leases", () => {
  test("acquire, refuse while held, fence a stale release, re-acquire after expiry with a higher epoch", async () => {
    const { store, ports } = fakeStore();
    expect((await commitWrites(store, { leases: [acquire("finalize:task_a")] })).ok).toBe(true);
    const held = await commitWrites(store, { leases: [acquire("finalize:task_b")] });
    expect(held.ok ? undefined : held.error.code).toBe("lease_held");
    ports.time.advance(30_001);
    expect((await commitWrites(store, { leases: [acquire("finalize:task_b")] })).ok).toBe(true);
    const stale = await commitWrites(store, { leases: [release(1)] });
    expect(stale.ok ? undefined : stale.error.code).toBe("stale_lease_epoch");
    expect((await commitWrites(store, { leases: [release(2)] })).ok).toBe(true);
  });

  test("a lease held by the previous boot is released at start with its epoch raised", async () => {
    const { store, ports, path, registry } = fakeStore();
    await runRecovery(store);
    await commitWrites(store, { leases: [acquire("finalize:task_a", 3_600_000)] });
    store.close();
    const restarted = Store.open({ path, registry, ports });
    await runRecovery(restarted);
    const stale = await commitWrites(restarted, { leases: [release(1)] });
    expect(stale.ok ? undefined : stale.error.code).toBe("stale_lease_epoch");
    expect(count(path, "leases", "name = ? AND holder IS NULL AND epoch = 2", NAME)).toBe(1);
    expect(count(path, "audit", "entity = 'lease' AND entity_id = ? AND to_state = 'expired'", NAME)).toBe(1);
    expect((await commitWrites(restarted, { leases: [acquire("finalize:task_b")] })).ok).toBe(true);
    expect(count(path, "leases", "name = ? AND epoch = 3", NAME)).toBe(1);
  });
});
