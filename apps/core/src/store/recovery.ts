// Restart recovery (`recovery.run`, overview §8.2, T11). In order, under one boot id: open +
// integrity + migrate (`Store.open`), expire every outbox claim and lease of the previous process,
// apply class rules to every `in_flight` row, re-arm durable timers, then module recovery hooks in
// their declared order. Every step is idempotent, so a recovery interrupted at any step and run
// again reaches the same end state and executes nothing twice.
import type { BootId } from "@talktalk/protocol";

import { inFlightRule } from "./outbox-rules.ts";
import { listOutbox } from "./rows.ts";
import { Store, type StoreOptions } from "./store.ts";
import { mergeWrites, type InternalWrites } from "./writes.ts";

export const RECOVERY_STEPS = [
  "boot",
  "expire_claims",
  "expire_leases",
  "in_flight",
  "rearm_timers",
  "module_hooks",
] as const;
export type RecoveryStep = (typeof RECOVERY_STEPS)[number];

export interface RecoveryOptions {
  /** Test-only: called after each step (throw to simulate a crash during recovery). */
  readonly afterStep?: (step: RecoveryStep) => void;
}

const ACTOR = "code:store.recovery";

export async function runRecovery(store: Store, options: RecoveryOptions = {}): Promise<BootId> {
  const after = (step: RecoveryStep) => options.afterStep?.(step);
  const bootId = store.ports.ids.id("boot");
  store.setBoot(bootId);
  await store.transact("recovery.boot", ACTOR, (scope) => {
    scope.sql.write(
      "meta.boot",
      "INSERT INTO meta (key, value) VALUES ('boot', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      bootId,
    );
    return {
      value: undefined,
      writes: { audit: [{ entity: "store", id: bootId, from: null, to: "booted", decider: ACTOR }] },
    };
  });
  after("boot");

  await store.transact("recovery.expire_claims", ACTOR, (scope) => {
    const claimed = listOutbox(scope.sql, "status = 'claimed'");
    const writes: InternalWrites = {
      outbox: claimed.map((row) => ({
        id: row.id,
        expect: { status: "claimed", epoch: row.claimEpoch },
        status: "pending",
        raiseEpoch: true,
        audit: {
          entity: "outbox",
          id: row.id,
          from: "claimed",
          to: "pending",
          reason: "previous_boot",
          decider: `${ACTOR}.expire_claims`,
        },
      })),
    };
    return { value: undefined, writes };
  });
  after("expire_claims");

  await store.transact("recovery.expire_leases", ACTOR, (scope) => {
    const held = scope.sql
      .all("SELECT name, epoch FROM leases WHERE holder IS NOT NULL AND (boot_id IS NULL OR boot_id <> ?)", bootId)
      .map((rec) => ({ name: rec.str("name"), epoch: rec.num("epoch") }));
    for (const lease of held) {
      scope.sql.write(
        "lease.expire",
        "UPDATE leases SET holder = NULL, until_ms = 0, epoch = epoch + 1 WHERE name = ? AND epoch = ?",
        lease.name,
        lease.epoch,
      );
    }
    const audit = held.map((lease) => ({
      entity: "lease",
      id: lease.name,
      from: "held",
      to: "expired",
      reason: "previous_boot",
      decider: `${ACTOR}.expire_leases`,
      refs: { epoch: lease.epoch },
    }));
    return { value: undefined, writes: { audit } };
  });
  after("expire_leases");

  await store.transact("recovery.in_flight", ACTOR, (scope, ctx) => {
    const rows = listOutbox(scope.sql, "status = 'in_flight'");
    return {
      value: undefined,
      writes: mergeWrites(...rows.map((row) => inFlightRule(store.registry, ctx, row, "crash"))),
    };
  });
  after("in_flight");

  store.rearmTimers();
  after("rearm_timers");

  for (const hook of store.registry.recoveryHooks()) {
    await hook.fn({ bootId, commit: (command, handler) => store.commit(command, handler) });
  }
  after("module_hooks");
  return bootId;
}

/** Open the store and run recovery: the core's start sequence. */
export async function startStore(options: StoreOptions & RecoveryOptions): Promise<Store> {
  const store = Store.open(options);
  try {
    await runRecovery(store, options);
  } catch (error) {
    store.close();
    throw error;
  }
  return store;
}
