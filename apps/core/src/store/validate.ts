// Validation of a decision before anything is written (design.md D1). Programming errors throw
// (`missing_decider`, unknown entity: nothing written, nothing receipted); domain refusals return a
// `Failure` that the commit receipts (`stale_version`, `invalid_transition`, `lease_held`, …).
// Because the writer holds `BEGIN IMMEDIATE`, rows read here cannot change before the writes; the
// UPDATE statements still carry `WHERE version = ?` as the compare-and-set.
import { stateSpec, statesOf, transition } from "@talktalk/protocol";

import { failure, StoreError, type Failure } from "./errors.ts";
import type { ReadContext, JsonObject, OutboxStatus } from "./types.ts";
import type { InternalWrites } from "./writes.ts";

const RESERVED_FIELDS = new Set(["entity", "id", "version", "state", "since", "reason", "asOf"]);

/** Outbox lifecycle (overview §2.2). `unknown -> pending` does not exist: nothing resends (INV-OUTBOX-002). */
export const OUTBOX_TRANSITIONS: Readonly<Record<OutboxStatus, readonly OutboxStatus[]>> = {
  pending: ["claimed", "superseded"],
  claimed: ["in_flight", "pending", "superseded"],
  in_flight: ["in_flight", "done", "failed", "unknown", "pending"],
  unknown: ["done", "failed"],
  done: [],
  failed: [],
  superseded: [],
};

export function assertOutboxTransition(id: string, from: OutboxStatus, to: OutboxStatus): void {
  if (!OUTBOX_TRANSITIONS[from].includes(to)) {
    throw new StoreError("handler_failed", `outbox ${id}: ${from} -> ${to} is not an outbox transition`, {
      id,
      from,
      to,
    });
  }
}

function requireDecider(decider: string | undefined, where: string): void {
  if (typeof decider !== "string" || decider.length === 0) {
    throw new StoreError("missing_decider", `${where} has no decider (rule id, owner, or code path)`, { where });
  }
}

function checkFields(fields: JsonObject | undefined, where: string): void {
  for (const key of Object.keys(fields ?? {})) {
    if (RESERVED_FIELDS.has(key))
      throw new StoreError("handler_failed", `${where}: field "${key}" is reserved`, { where });
  }
}

function reasonProblem(entity: string, state: string, reason: string | null | undefined): string | undefined {
  if (reason === undefined || reason === null) return undefined;
  return stateSpec(entity, state)?.reasons.includes(reason) === true
    ? undefined
    : `${entity}.${state} has no reason "${reason}"`;
}

function deciders(writes: InternalWrites): void {
  writes.changes?.forEach((change, i) => requireDecider(change.decider, `changes[${i}]`));
  writes.audit?.forEach((entry, i) => requireDecider(entry.decider, `audit[${i}]`));
  writes.supersede?.forEach((op, i) => requireDecider(op.decider, `supersede[${i}]`));
  writes.outbox?.forEach((op, i) => {
    if (op.audit !== undefined) requireDecider(op.audit.decider, `outbox[${i}].audit`);
  });
}

function changes(ctx: ReadContext, writes: InternalWrites): Failure | undefined {
  const seen = new Set<string>();
  for (const [i, change] of (writes.changes ?? []).entries()) {
    const key = `${change.entity}:${change.id}`;
    if (seen.has(key)) throw new StoreError("handler_failed", `changes[${i}]: ${key} changed twice in one decision`);
    seen.add(key);
    checkFields(change.fields, `changes[${i}]`);
    const current = ctx.get(change.entity, change.id);
    if (change.op === "insert") {
      if (current !== undefined) {
        return failure("stale_version", `${key} already exists`, {
          entity: change.entity,
          id: change.id,
          expected: 0,
          actual: current.version,
        });
      }
      if (!statesOf(change.entity).includes(change.state)) {
        return failure("invalid_args", `${change.entity} has no state "${change.state}"`, {
          entity: change.entity,
          state: change.state,
        });
      }
      const problem = reasonProblem(change.entity, change.state, change.reason);
      if (problem !== undefined) return failure("invalid_args", problem, { entity: change.entity, id: change.id });
      continue;
    }
    if (current === undefined)
      return failure("not_found", `${key} does not exist`, { entity: change.entity, id: change.id });
    if (current.version !== change.expectedVersion) {
      return failure("stale_version", `${key} is at version ${current.version}, expected ${change.expectedVersion}`, {
        entity: change.entity,
        id: change.id,
        expected: change.expectedVersion,
        actual: current.version,
      });
    }
    const next = change.state ?? current.state;
    if (next !== current.state) {
      const guard = transition(change.entity, change.id, current.state, next);
      if (!guard.ok) return failure(guard.error.code, guard.error.message, guard.error.details);
    }
    const problem = reasonProblem(change.entity, next, change.reason === undefined ? current.reason : change.reason);
    if (problem !== undefined) return failure("invalid_args", problem, { entity: change.entity, id: change.id });
  }
  return undefined;
}

function leasesAndTimers(ctx: ReadContext, writes: InternalWrites): Failure | undefined {
  for (const op of writes.leases ?? []) {
    const lease = ctx.lease(op.name);
    if (op.op === "acquire") {
      if (!(op.ttlMs > 0)) throw new StoreError("handler_failed", `lease ${op.name}: ttlMs must be > 0`);
      if (lease !== undefined && lease.holder !== null && lease.until > ctx.nowMs) {
        return failure("lease_held", `lease ${op.name} is held until ${lease.until}`, {
          name: op.name,
          epoch: lease.epoch,
        });
      }
    } else if (lease === undefined || lease.holder === null || lease.epoch !== op.epoch) {
      return failure("stale_lease_epoch", `lease ${op.name}: epoch ${op.epoch} is not the current holder's`, {
        name: op.name,
        presented: op.epoch,
        current: lease?.epoch ?? 0,
      });
    }
  }
  for (const op of writes.timers ?? []) {
    if (op.op === "arm" && ctx.timer(op.id)?.fired === true) {
      return failure("conflict", `timer ${op.id} already fired; timer ids fire at most once`, { timerId: op.id });
    }
  }
  return undefined;
}

/** Throws for programming errors; returns a receiptable failure for domain refusals. */
export function validateWrites(ctx: ReadContext, writes: InternalWrites): Failure | undefined {
  deciders(writes);
  return changes(ctx, writes) ?? leasesAndTimers(ctx, writes);
}
