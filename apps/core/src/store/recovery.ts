// Restart recovery (`recovery.run`, overview §8.2, T11). In order, under one boot id: open +
// integrity + migrate (`Store.open`), expire every outbox claim and lease of the previous process,
// apply class rules to every `in_flight` row, re-arm durable timers, then module recovery hooks in
// their declared order. Every step is idempotent, so a recovery interrupted at any step and run
// again reaches the same end state and executes nothing twice.
import type { BootId } from "@talktalk/protocol";

import { isStoreError, StoreError } from "./errors.ts";
import { inFlightRule } from "./outbox-rules.ts";
import { findSecret } from "./persist-filter.ts";
import type { Registry } from "./registry.ts";
import { listOutbox, readOutbox } from "./rows.ts";
import { Store, type StoreOptions } from "./store.ts";
import type { OutboxRow, ReadContext } from "./types.ts";
import { validateWrites } from "./validate.ts";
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

/** Why `writes` may not be applied (validation or a persist filter), or undefined if they may. */
function refusal(registry: Registry, ctx: ReadContext, writes: InternalWrites): string | undefined {
  try {
    const failed = validateWrites(ctx, writes);
    if (failed !== undefined) return failed.code;
  } catch (error) {
    return error instanceof StoreError ? error.code : "handler_failed";
  }
  return findSecret(registry.persistFilters(), writes, "") === undefined ? undefined : "secret_in_payload";
}

/**
 * One row's class rule, checked like any command's writes. If its module hook's writes are refused,
 * the row still takes its class rule without the hook, and the refusal is audited, so a faulty hook
 * can never make recovery fail (and the core crash-loop at start).
 */
function checkedRule(registry: Registry, ctx: ReadContext, row: OutboxRow, forced?: string): InternalWrites {
  let writes: InternalWrites = {};
  let refused: string | undefined = forced;
  try {
    if (refused === undefined) {
      writes = inFlightRule(registry, ctx, row, "crash");
      refused = refusal(registry, ctx, writes);
    }
  } catch {
    refused = "hook_threw";
  }
  if (refused === undefined) return writes;
  const audit = { entity: "outbox", id: row.id, decider: `${ACTOR}.hook_refused`, refs: { type: row.type, refused } };
  return mergeWrites(inFlightRule(registry, ctx, row, "crash", refused), { audit: [audit] });
}

/** A deterministic refusal of a recovery transaction's writes, as opposed to an environment failure. */
function isHookRefusal(error: unknown): error is StoreError {
  return error instanceof StoreError && !isStoreError(error, "store_unavailable") && !isStoreError(error, "store_busy");
}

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

  for (const { id } of store.outbox.inFlight()) {
    const recover = (forced?: string) =>
      store.transact("recovery.in_flight", ACTOR, (scope, ctx) => {
        const row = readOutbox(scope.sql, id);
        if (row?.status !== "in_flight") return { value: undefined };
        return { value: undefined, writes: checkedRule(store.registry, ctx, row, forced) };
      });
    try {
      await recover();
    } catch (error) {
      // Applying the hook's writes was refused and the transaction rolled back: a transition observer
      // (`observer_failed`), the final-state deletion check (`conflict`), a module constraint, … Treat
      // it like any refused hook, so neither a faulty hook nor an observer can stop start-up. Only an
      // environment failure (read-only after an I/O error, a database that stayed busy) stops recovery.
      if (!isHookRefusal(error)) throw error;
      await recover(error.code);
    }
  }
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
