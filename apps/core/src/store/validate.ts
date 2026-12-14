// Validation of a decision before anything is written (design.md D1). Programming errors throw
// (`missing_decider`, unknown entity: nothing written, nothing receipted); domain refusals return a
// `Failure` that the commit receipts (`stale_version`, `invalid_transition`, `lease_held`, …).
// Because the writer holds `BEGIN IMMEDIATE`, rows read here cannot change before the writes; the
// UPDATE statements still carry `WHERE version = ?` as the compare-and-set.
import { stateSpec, statesOf, transition } from "@talktalk/protocol";

import { failure, StoreError, type Failure } from "./errors.ts";
import { isPrecondition } from "./record.ts";
import { validateRecords, versionProblem } from "./records.ts";
import type { FieldPatch, ReadContext } from "./types.ts";
import type { InternalWrites } from "./writes.ts";

const RESERVED_FIELDS = new Set(["entity", "id", "version", "state", "since", "reason", "asOf"]);

function requireDecider(decider: string | undefined, where: string): void {
  if (typeof decider !== "string" || decider.length === 0) {
    throw new StoreError("missing_decider", `${where} has no decider (rule id, owner, or code path)`, { where });
  }
}

function checkFields(fields: FieldPatch | undefined, where: string): void {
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
  writes.records?.forEach((op, i) => requireDecider(op.decider, `records[${i}]`));
  writes.audit?.forEach((entry, i) => requireDecider(entry.decider, `audit[${i}]`));
  writes.supersede?.forEach((op, i) => requireDecider(op.decider, `supersede[${i}]`));
  writes.outbox?.forEach((op, i) => {
    if (op.audit !== undefined) requireDecider(op.audit.decider, `outbox[${i}].audit`);
  });
}

function changes(ctx: ReadContext, writes: InternalWrites, seen: Set<string>): Failure | undefined {
  for (const [i, change] of (writes.changes ?? []).entries()) {
    const key = `${change.entity}:${change.id}`;
    if (seen.has(key)) throw new StoreError("handler_failed", `changes[${i}]: ${key} changed twice in one decision`);
    seen.add(key);
    const current = ctx.get(change.entity, change.id);
    const where = { entity: change.entity, id: change.id };
    if (change.op === "delete") {
      const refused = versionProblem(key, where, change.expectedVersion, current);
      if (refused !== undefined) return refused;
      continue;
    }
    checkFields(change.fields, `changes[${i}]`);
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
    const refused = versionProblem(key, where, change.expectedVersion, current);
    if (refused !== undefined || current === undefined) return refused;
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

const leaseKey = (name: string): string => `lease#${name}`;

function leasesAndTimers(ctx: ReadContext, writes: InternalWrites, seen: Set<string>): Failure | undefined {
  for (const [i, op] of (writes.leases ?? []).entries()) {
    // Each check reads the lease as committed so far; two ops on one name in a transaction would each
    // pass against the same old row, so a lease is operated on at most once per transaction.
    if (seen.has(leaseKey(op.name)))
      throw new StoreError("handler_failed", `leases[${i}]: lease ${op.name} used twice in one transaction`);
    seen.add(leaseKey(op.name));
    const lease = ctx.lease(op.name);
    if (op.op === "acquire") {
      if (!(op.ttlMs > 0)) throw new StoreError("handler_failed", `lease ${op.name}: ttlMs must be > 0`);
      if (lease !== undefined && lease.holder !== null && lease.until > ctx.nowMs) {
        return failure("lease_held", `lease ${op.name} is held until ${lease.until}`, {
          name: op.name,
          epoch: lease.epoch,
        });
      }
    } else if (
      lease === undefined ||
      lease.holder === null ||
      lease.epoch !== op.epoch ||
      (op.op === "renew" &&
        (lease.holder !== op.holder || lease.until <= ctx.nowMs || !Number.isSafeInteger(op.ttlMs) || op.ttlMs <= 0))
    ) {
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
function effectShapes(writes: InternalWrites): void {
  writes.effects?.forEach((effect, i) => {
    const list: unknown = effect.preconditions ?? [];
    if (!Array.isArray(list)) throw new StoreError("handler_failed", `effects[${i}].preconditions is not a list`);
    list.forEach((entry: unknown, j) => {
      if (!isPrecondition(entry)) {
        throw new StoreError("handler_failed", `effects[${i}].preconditions[${j}] is not {kind, ref, expected}`);
      }
    });
  });
}

/** The `entity:id` / `kind:id` / lease keys a write set changes (the keys `validateWrites` tracks in `seen`). */
export function writtenKeys(writes: InternalWrites): Set<string> {
  return new Set([
    ...(writes.changes ?? []).map((change) => `${change.entity}:${change.id}`),
    ...(writes.records ?? []).map((op) => `${op.kind}:${op.id}`),
    ...(writes.leases ?? []).map((op) => leaseKey(op.name)),
  ]);
}

/**
 * `seen` holds the `entity:id` / `kind:id` keys already written in this transaction, so that a row
 * or record changes at most once per transaction (observer rounds share one set).
 */
export function validateWrites(
  ctx: ReadContext,
  writes: InternalWrites,
  seen: Set<string> = new Set(),
): Failure | undefined {
  deciders(writes);
  effectShapes(writes);
  return (
    changes(ctx, writes, seen) ?? validateRecords(ctx, writes.records ?? [], seen) ?? leasesAndTimers(ctx, writes, seen)
  );
}
