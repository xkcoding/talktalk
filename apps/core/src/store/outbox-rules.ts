// Effect class rules and the result commands (design.md D7, D8; INV-OUTBOX-002, -006, -007).
// An ambiguous result, a deadline expiry and a crash with the row `in_flight` share one rule:
// `idempotent` re-runs (bounded), `probeable` runs its read-only probe, `once` becomes `unknown`.
// `unknown` leaves only by an owner `effect.resolve` or a confirmed fact; nothing resends it.
import type { EffectId } from "@talktalk/protocol";

import type { InternalDecision, InternalHandler } from "./commit.ts";
import { failure } from "./errors.ts";
import { DEFAULT_IDEMPOTENT_ATTEMPTS, type ExecutorResult, type ProbeOutcome, type Registry } from "./registry.ts";
import {
  OWNER,
  type HandlerContext,
  type JsonValue,
  type OutboxRow,
  type OutboxStatus,
  type ReadContext,
} from "./types.ts";
import { mergeWrites, type InternalWrites, type OutboxSet } from "./writes.ts";

const set = (row: OutboxRow, change: Omit<OutboxSet, "id" | "expect">): OutboxSet => ({
  id: row.id,
  expect: { status: row.status, epoch: row.claimEpoch },
  ...change,
});

const audit = (row: OutboxRow, to: OutboxStatus, decider: string, reason: string | null, refs = {}) => ({
  entity: "outbox",
  id: row.id,
  from: row.status,
  to,
  reason,
  decider,
  refs: { type: row.type, ...refs },
});

/** Mark `row` unknown (epoch raised) and run its module's unknown hook in the same transaction. */
function toUnknown(
  registry: Registry,
  ctx: ReadContext,
  row: OutboxRow,
  reason: string,
  decider: string,
  withHooks = true,
): InternalWrites {
  const own = {
    outbox: [set(row, { status: "unknown", raiseEpoch: true, reason, audit: audit(row, "unknown", decider, reason) })],
  };
  const hook = withHooks ? registry.effect(row.type)?.onUnknown : undefined;
  if (hook === undefined) return own;
  return mergeWrites(own, hook(ctx, { ...row, status: "unknown", claimEpoch: row.claimEpoch + 1, reason }));
}

export type UnclearCause = "ambiguous" | "deadline" | "crash";

/**
 * The class rule for an `in_flight` row whose outcome the store cannot know. `withHooks: false`
 * leaves out the module's unknown hook (recovery's fallback when the hook's writes are refused).
 */
export function inFlightRule(
  registry: Registry,
  ctx: ReadContext,
  row: OutboxRow,
  cause: UnclearCause,
  withHooks = true,
): InternalWrites {
  if (row.class === "probeable") {
    if (row.phase === "probe") return { outbox: [set(row, { status: "in_flight", nextAt: ctx.nowMs })] };
    return {
      outbox: [
        set(row, {
          status: "in_flight",
          phase: "probe",
          raiseEpoch: true,
          probeErrors: 0,
          nextAt: ctx.nowMs,
          reason: cause,
          audit: audit(row, "in_flight", "code:store.outbox.probe", cause),
        }),
      ],
    };
  }
  if (row.class === "idempotent") {
    const max = registry.effect(row.type)?.retry?.maxAttempts ?? DEFAULT_IDEMPOTENT_ATTEMPTS;
    if (row.attempts < max) {
      return {
        outbox: [
          set(row, {
            status: "pending",
            raiseEpoch: true,
            nextAt: ctx.nowMs,
            reason: cause,
            audit: audit(row, "pending", "code:store.outbox.rerun_idempotent", cause, { attempts: row.attempts }),
          }),
        ],
      };
    }
    return toUnknown(
      registry,
      ctx,
      row,
      `${cause}_attempts_exhausted`,
      "code:store.outbox.rerun_idempotent",
      withHooks,
    );
  }
  return toUnknown(registry, ctx, row, cause, "code:store.outbox.once_unknown", withHooks);
}

export interface ResultArgs {
  readonly outboxId: EffectId;
  readonly claimEpoch: number;
  readonly result: ExecutorResult;
}

type Outcome = { readonly status: OutboxStatus };

function stale(row: OutboxRow, presented: number, what: string, entry: JsonValue): InternalDecision<Outcome> {
  return {
    reject: failure(
      "stale_claim_epoch",
      `${what} for ${row.id} under epoch ${presented}; row is ${row.status} at epoch ${row.claimEpoch}`,
      {
        outboxId: row.id,
        presented,
        current: row.claimEpoch,
      },
    ),
    record: {
      audit: [
        audit(row, row.status, "code:store.outbox.stale_result", null, { presented, current: row.claimEpoch, what }),
      ],
      evidence: [{ id: row.id, entry }],
    },
  };
}

function withResultHook(
  registry: Registry,
  ctx: ReadContext,
  row: OutboxRow,
  own: InternalWrites,
  result: ExecutorResult,
) {
  const hook = registry.effect(row.type)?.onResult;
  return hook === undefined ? own : mergeWrites(own, hook(ctx, row, result));
}

/** `effect.completed | effect.failed | effect.ambiguous` for `(outboxId, claimEpoch)`. */
export function resultHandler(registry: Registry, args: ResultArgs): InternalHandler<Outcome> {
  return (ctx: HandlerContext) => {
    const row = ctx.outbox(args.outboxId);
    if (row === undefined) return { reject: failure("not_found", `outbox ${args.outboxId} does not exist`) };
    if (row.status !== "in_flight" || row.phase !== "run" || row.claimEpoch !== args.claimEpoch) {
      return stale(row, args.claimEpoch, `effect.${args.result.kind}`, {
        late: args.result,
        epoch: args.claimEpoch,
        at: ctx.at,
      });
    }
    const { result } = args;
    if (result.kind === "completed") {
      const own = { outbox: [set(row, { status: "done", result: result.value ?? null })] };
      return { result: { status: "done" }, ...withResultHook(registry, ctx, row, own, result) };
    }
    if (result.kind === "failed") {
      const retry = row.class === "idempotent" ? registry.effect(row.type)?.retry : undefined;
      if (retry !== undefined && row.attempts < retry.maxAttempts) {
        const nextAt = ctx.nowMs + retry.backoffMs * 2 ** (row.attempts - 1);
        const decider = "code:store.outbox.retry_idempotent";
        const retryAudit = audit(row, "pending", decider, "failed", { attempts: row.attempts });
        return {
          result: { status: "pending" },
          outbox: [set(row, { status: "pending", raiseEpoch: true, nextAt, audit: retryAudit })],
        };
      }
      const own = { outbox: [set(row, { status: "failed", result: result.error ?? null })] };
      return { result: { status: "failed" }, ...withResultHook(registry, ctx, row, own, result) };
    }
    const writes = inFlightRule(registry, ctx, row, "ambiguous");
    return { result: { status: writes.outbox?.[0]?.status ?? "in_flight" }, ...writes };
  };
}

/**
 * `effect.unrecordable`: the worker could not commit the result or probe verdict of an `in_flight`
 * row (a module hook that cannot be applied, or another deterministic refusal). The row becomes
 * `unknown` without running module hooks (they may be what fails); the audit row names the cause.
 */
export function unrecordableHandler(outboxId: EffectId, claimEpoch: number, code: string): InternalHandler<Outcome> {
  return (ctx) => {
    const row = ctx.outbox(outboxId);
    if (row === undefined || row.status !== "in_flight" || row.claimEpoch !== claimEpoch) {
      return { result: { status: row?.status ?? "done" } };
    }
    const reason = "result_not_recorded";
    const entry = audit(row, "unknown", "code:store.outbox.unrecordable", reason, { code });
    return {
      result: { status: "unknown" },
      outbox: [set(row, { status: "unknown", raiseEpoch: true, reason, audit: entry })],
    };
  };
}

/** `effect.deadline`: the executor exceeded its deadline; treated as ambiguous with the epoch raised. */
export function deadlineHandler(registry: Registry, outboxId: EffectId, claimEpoch: number): InternalHandler<Outcome> {
  return (ctx) => {
    const row = ctx.outbox(outboxId);
    if (row === undefined || row.status !== "in_flight" || row.phase !== "run" || row.claimEpoch !== claimEpoch) {
      return { result: { status: row?.status ?? "done" } };
    }
    const writes = inFlightRule(registry, ctx, row, "deadline");
    return { result: { status: writes.outbox?.[0]?.status ?? "in_flight" }, ...writes };
  };
}

/** `effect.probed`: a probe's verdict. "Not confirmed" never re-arms the effect (overview §12.1 Q8). */
export function probeHandler(
  registry: Registry,
  outboxId: EffectId,
  claimEpoch: number,
  outcome: ProbeOutcome,
): InternalHandler<Outcome> {
  return (ctx) => {
    const row = ctx.outbox(outboxId);
    if (row === undefined) return { reject: failure("not_found", `outbox ${outboxId} does not exist`) };
    const probing = row.status === "in_flight" && row.phase === "probe";
    if ((!probing && row.status !== "unknown") || row.claimEpoch !== claimEpoch) {
      return stale(row, claimEpoch, "effect.probed", { probe: outcome, epoch: claimEpoch, at: ctx.at });
    }
    const decider = `probe:${row.type}`;
    if (outcome.kind === "confirmed") {
      const refs = outcome.ref === undefined ? {} : { fact: outcome.ref };
      return {
        result: { status: "done" },
        outbox: [set(row, { status: "done", audit: audit(row, "done", decider, "probe_confirmed", refs) })],
      };
    }
    if (!probing) return { result: { status: "unknown" } };
    if (outcome.kind === "not_confirmed") {
      return { result: { status: "unknown" }, ...toUnknown(registry, ctx, row, "probe_not_confirmed", decider) };
    }
    const probe = registry.effect(row.type)?.probe;
    const errors = row.probeErrors + 1;
    if (probe === undefined || errors >= probe.maxErrors) {
      return { result: { status: "unknown" }, ...toUnknown(registry, ctx, row, "probe_errors_exhausted", decider) };
    }
    const nextAt = ctx.nowMs + (probe.backoffMs ?? 0) * 2 ** (errors - 1);
    return {
      result: { status: "in_flight" },
      // The epoch is the probe round's claim: a second verdict for the same round is stale.
      outbox: [set(row, { status: "in_flight", probeErrors: errors, nextAt, raiseEpoch: true })],
    };
  };
}

/** `effect.resolve`: only the owner moves `unknown` to `done | failed` (INV-OUTBOX-002). */
export function resolveHandler(outboxId: EffectId, outcome: "done" | "failed"): InternalHandler<Outcome> {
  return (ctx) => {
    const row = ctx.outbox(outboxId);
    if (row === undefined) return { reject: failure("not_found", `outbox ${outboxId} does not exist`) };
    if (ctx.command.actor !== OWNER) {
      return {
        reject: failure("not_permitted", `only the owner may resolve ${outboxId}`, { actor: ctx.command.actor }),
        record: {
          audit: [
            audit(row, row.status, "code:store.outbox.resolve_refused", "not_permitted", { actor: ctx.command.actor }),
          ],
        },
      };
    }
    if (row.status !== "unknown") {
      return {
        reject: failure("invalid_transition", `outbox ${outboxId} is ${row.status}, not unknown`, {
          entity: "outbox",
          id: outboxId,
          from: row.status,
          to: outcome,
        }),
      };
    }
    return {
      result: { status: outcome },
      outbox: [set(row, { status: outcome, audit: audit(row, outcome, OWNER, "owner_resolved") })],
    };
  };
}

/** `effect.fact`: a registered resolver confirms what happened to an `unknown` row. */
export function factHandler(registry: Registry, outboxId: EffectId, fact: JsonValue): InternalHandler<Outcome> {
  return (ctx) => {
    const row = ctx.outbox(outboxId);
    if (row === undefined || row.status !== "unknown") {
      return {
        reject: failure("invalid_transition", `outbox ${outboxId} is not unknown`, { entity: "outbox", id: outboxId }),
      };
    }
    const resolver = registry.resolver(row.type);
    if (resolver === undefined) return { reject: failure("not_found", `no resolver for ${row.type}`) };
    const verdict = resolver(ctx, row, fact);
    if (!verdict.confirmed) return { reject: failure("conflict", `the fact does not confirm ${outboxId}`) };
    const decider = `resolver:${row.type}`;
    const entry = audit(row, verdict.outcome, decider, "fact_confirmed", { fact: verdict.ref });
    return { result: { status: verdict.outcome }, outbox: [set(row, { status: verdict.outcome, audit: entry })] };
  };
}
