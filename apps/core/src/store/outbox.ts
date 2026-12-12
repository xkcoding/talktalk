// Outbox claiming and the send gate (design.md D4–D6; INV-OUTBOX-003, -004, -005).
//   claim:     pending -> claimed, claimEpoch + 1, lease; only if no earlier row of its serial key
//              is pending, claimed or in_flight. At most one claim wins per row and epoch.
//   in_flight: claimed -> in_flight only with the claimer's epoch, after the registered
//              preconditions re-checked in the same transaction; a mismatch or an unregistered
//              kind supersedes the row and the executor is never invoked.
import type { EffectId, Id, IdPrefix } from "@talktalk/protocol";

import type { Clock } from "../kernel/ports.ts";
import { applyWrites } from "./apply.ts";
import { insertAudit, type WriteScope } from "./audit.ts";
import { isConstraint, isStoreError } from "./errors.ts";
import { guardHook } from "./outbox-rules.ts";
import { UNDECODABLE_PRECONDITION } from "./record.ts";
import type { Registry } from "./registry.ts";
import { createReadContext, listOutbox, readOutbox } from "./rows.ts";
import type { OutboxRow } from "./types.ts";
import type { Writer } from "./writer.ts";
import type { Applied } from "./writes.ts";

const NO_EARLIER_ACTIVE = `(serial_key IS NULL OR NOT EXISTS (
  SELECT 1 FROM outbox AS earlier
  WHERE earlier.serial_key = outbox.serial_key AND earlier.created_seq < outbox.created_seq
    AND earlier.status IN ('pending', 'claimed', 'in_flight')))`;

export type InFlightResult =
  | { readonly ok: true; readonly row: OutboxRow }
  | { readonly ok: false; readonly reason: "not_found" | "stale" | "superseded" | "read_only" };

export interface OutboxDeps {
  readonly afterCommit: () => void;
  readonly publish: (writes: Applied) => void;
  readonly writer: Writer;
  readonly registry: Registry;
  readonly clock: Clock;
  readonly newId: <P extends IdPrefix>(prefix: P) => Id<P>;
  readonly bootId: () => string | null;
}

class HookRefusal extends Error {}

export class Outbox {
  readonly #deps: OutboxDeps;

  constructor(deps: OutboxDeps) {
    this.#deps = deps;
  }

  #scope(actor: string): WriteScope {
    const { writer, registry, clock, newId } = this.#deps;
    return {
      sql: writer.sql,
      registry,
      commandId: null,
      actor,
      at: clock.now(),
      nowMs: clock.wallMs(),
      newId,
      bootId: this.#deps.bootId(),
    };
  }

  row(id: string): OutboxRow | undefined {
    return readOutbox(this.#deps.writer.sql, id);
  }

  rows(): OutboxRow[] {
    return listOutbox(this.#deps.writer.sql, "1 = 1");
  }

  /** Rows marked `in_flight` (recovery applies their class rules one at a time). */
  inFlight(): OutboxRow[] {
    return listOutbox(this.#deps.writer.sql, "status = 'in_flight'");
  }

  /** Pending rows a worker may claim now, in creation order (serial keys respected). */
  claimable(): OutboxRow[] {
    return listOutbox(
      this.#deps.writer.sql,
      `status = 'pending' AND next_at <= ? AND ${NO_EARLIER_ACTIVE}`,
      this.#deps.clock.wallMs(),
    );
  }

  /** Probe-phase rows whose probe is due. */
  probesDue(): OutboxRow[] {
    return listOutbox(
      this.#deps.writer.sql,
      "status = 'in_flight' AND phase = 'probe' AND next_at <= ?",
      this.#deps.clock.wallMs(),
    );
  }

  /** Whether some claim's lease has run out. */
  hasExpiredClaims(): boolean {
    const now = this.#deps.clock.wallMs();
    return (
      this.#deps.writer.sql.get(
        "SELECT 1 AS hit FROM outbox WHERE status = 'claimed' AND lease_until < ? LIMIT 1",
        now,
      ) !== undefined
    );
  }

  /** Earliest future time a pending retry or a probe becomes due, if any. */
  nextDueAt(): number | undefined {
    const now = this.#deps.clock.wallMs();
    const rec = this.#deps.writer.sql.get(
      "SELECT MIN(next_at) AS due FROM outbox WHERE (status = 'pending' OR (status = 'in_flight' AND phase = 'probe')) AND next_at > ?",
      now,
    );
    return rec?.numOrNull("due") ?? undefined;
  }

  /** Claim `id`; the new epoch, or undefined if another claim won, the row is not claimable, or the store is read-only. */
  async claim(id: EffectId, worker: string, leaseMs: number): Promise<number | undefined> {
    const now = this.#deps.clock.wallMs();
    try {
      return await this.#deps.writer.run("outbox.claim", () => {
        const row = this.#deps.writer.sql.writeReturning(
          "outbox.claim",
          `UPDATE outbox SET status = 'claimed', claim_epoch = claim_epoch + 1, lease_until = ?, claimed_by = ?, updated_at = ?
           WHERE id = ? AND status = 'pending' AND next_at <= ? AND ${NO_EARLIER_ACTIVE}
           RETURNING claim_epoch`,
          now + leaseMs,
          worker,
          this.#deps.clock.now(),
          id,
          now,
        );
        return row?.num("claim_epoch");
      });
    } catch (error) {
      if (isStoreError(error, "store_unavailable")) return undefined;
      throw error;
    }
  }

  /** The send gate: move a claimed row to `in_flight` under the claimer's epoch, or refuse. */
  async markInFlight(id: EffectId, epoch: number, worker: string): Promise<InFlightResult> {
    try {
      let applied: Applied | undefined;
      return await this.#deps.writer.run(
        "outbox.in_flight",
        () => {
          applied = undefined;
          return this.#gate(id, epoch, worker, (result) => {
            applied = result;
          });
        },
        () => {
          this.#deps.afterCommit();
          if (applied) this.#deps.publish(applied);
        },
      );
    } catch (error) {
      if (isStoreError(error, "store_unavailable")) return { ok: false, reason: "read_only" };
      throw error;
    }
  }

  #gate(id: EffectId, epoch: number, worker: string, capture: (result: Applied) => void): InFlightResult {
    const scope = this.#scope(`code:outbox.worker:${worker}`);
    const row = readOutbox(scope.sql, id);
    if (row === undefined) return { ok: false, reason: "not_found" };
    if (row.status !== "claimed" || row.claimEpoch !== epoch) {
      insertAudit(scope, {
        entity: "outbox",
        id,
        from: row.status,
        to: row.status,
        reason: "stale_in_flight_attempt",
        decider: "code:store.outbox.in_flight_cas",
        refs: { presented: epoch, current: row.claimEpoch, worker },
      });
      return { ok: false, reason: "stale" };
    }
    const ctx = createReadContext(scope);
    for (const precondition of row.preconditions) {
      const check = this.#deps.registry.precondition(precondition.kind);
      const verdict = check === undefined ? undefined : check(ctx, precondition.ref, precondition.expected);
      if (verdict?.ok === true) continue;
      const reason =
        precondition.kind === UNDECODABLE_PRECONDITION.kind
          ? "precondition_undecodable"
          : verdict === undefined
            ? "precondition_unknown_kind"
            : "precondition_failed";
      const detail = verdict === undefined ? "kind not registered" : verdict.detail;
      applyWrites(scope, {
        outbox: [
          {
            id,
            expect: { status: "claimed", epoch },
            status: "superseded",
            reason,
            audit: {
              entity: "outbox",
              id,
              from: "claimed",
              to: "superseded",
              reason,
              decider: "code:store.outbox.send_gate",
              refs: { kind: precondition.kind, ref: precondition.ref, detail },
            },
          },
        ],
      });
      return { ok: false, reason: "superseded" };
    }
    const hook = scope.registry.effect(row.type)?.onInFlight;
    const enter = (): InFlightResult => {
      scope.sql.write(
        "outbox.in_flight",
        `UPDATE outbox SET status = 'in_flight', phase = 'run', attempts = attempts + 1, updated_at = ?
       WHERE id = ? AND status = 'claimed' AND claim_epoch = ?`,
        scope.at,
        id,
        epoch,
      );
      const updated = readOutbox(scope.sql, id);
      if (updated && hook) {
        const guarded = guardHook(scope.registry, ctx, {}, () => hook(ctx, updated));
        if (!guarded.ok) throw new HookRefusal(guarded.code);
        capture(applyWrites(scope, guarded.writes));
      }
      return updated === undefined ? { ok: false, reason: "not_found" } : { ok: true, row: updated };
    };
    if (!hook) return enter();
    // A savepoint also undoes partial writes when an observer or constraint refuses the hook.
    try {
      return scope.sql.db.transaction(enter)();
    } catch (error) {
      if (!(error instanceof HookRefusal || isStoreError(error) || isConstraint(error))) throw error;
      const code = error instanceof HookRefusal ? error.message : isStoreError(error) ? error.code : "constraint";
      const reason = code === "hook_threw" ? code : "hook_refused";
      capture(
        applyWrites(scope, {
          outbox: [
            {
              id,
              expect: { status: "claimed", epoch },
              status: "superseded",
              reason,
              audit: {
                entity: "outbox",
                id,
                from: "claimed",
                to: "superseded",
                reason,
                decider: "code:store.outbox.send_gate",
                refs: { code },
              },
            },
          ],
        }),
      );
      return { ok: false, reason: "superseded" };
    }
  }

  /** Claims whose lease ran out go back to `pending`; the next claim raises the epoch, so the old claim is fenced (overview §8.1). */
  async expireLeases(): Promise<number> {
    return this.#deps.writer.run("outbox.expire_leases", () => {
      const scope = this.#scope("code:store.outbox");
      const expired = listOutbox(scope.sql, "status = 'claimed' AND lease_until < ?", scope.nowMs);
      for (const row of expired) {
        applyWrites(scope, {
          outbox: [
            {
              id: row.id,
              expect: { status: "claimed", epoch: row.claimEpoch },
              status: "pending",
              audit: {
                entity: "outbox",
                id: row.id,
                from: "claimed",
                to: "pending",
                reason: "lease_expired",
                decider: "code:store.outbox.expire_leases",
                refs: { epoch: row.claimEpoch },
              },
            },
          ],
        });
      }
      return expired.length;
    });
  }
}
