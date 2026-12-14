// Effect class rules and the result commands (design.md D7, D8; INV-OUTBOX-002, -006, -007).
// An ambiguous result, a deadline expiry and a crash with the row `in_flight` share one rule:
// `idempotent` re-runs (bounded), `probeable` runs its read-only probe, `once` becomes `unknown`.
// `unknown` leaves only by an owner `effect.resolve` or a confirmed fact; nothing resends it.
import type { EffectId } from "@talktalk/protocol";

import type { InternalDecision, InternalHandler } from "./commit.ts";
import { failure, StoreError } from "./errors.ts";
import { findSecret } from "./persist-filter.ts";
import { DEFAULT_IDEMPOTENT_ATTEMPTS, type ExecutorResult, type ProbeOutcome, type Registry } from "./registry.ts";
import {
  OWNER,
  type HandlerContext,
  type JsonValue,
  type OutboxRow,
  type OutboxStatus,
  type ReadContext,
  type Writes,
} from "./types.ts";
import { validateWrites } from "./validate.ts";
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

type Guarded = { readonly ok: true; readonly writes: InternalWrites } | { readonly ok: false; readonly code: string };

/**
 * Run a module hook and check its writes together with the store's own, exactly as a command's
 * writes are checked (validation, persist filters). A hook that throws or whose writes would be
 * refused is reported, never applied, so it cannot stall the row or fail the transaction.
 */
export function guardHook(registry: Registry, ctx: ReadContext, own: InternalWrites, hook: () => Writes): Guarded {
  let extra: Writes;
  try {
    extra = hook();
  } catch {
    return { ok: false, code: "hook_threw" };
  }
  const writes = mergeWrites(own, extra);
  let refused: string | undefined;
  try {
    refused = validateWrites(ctx, writes)?.code;
  } catch (error) {
    refused = error instanceof StoreError ? error.code : "handler_failed";
  }
  if (refused === undefined && findSecret(registry.persistFilters(), extra, "") !== undefined)
    refused = "secret_in_payload";
  return refused === undefined ? { ok: true, writes } : { ok: false, code: refused };
}

/**
 * Mark `row` unknown (epoch raised) and run its module's unknown hook in the same transaction, so
 * the module raises the owner-facing item. If that hook throws or its writes are refused, the row
 * still becomes unknown, without the hook (audited).
 */
function toUnknown(
  registry: Registry,
  ctx: ReadContext,
  row: OutboxRow,
  reason: string,
  decider: string,
  skipHooks?: string,
  extra: { readonly result?: JsonValue; readonly refs?: Readonly<Record<string, JsonValue>> } = {},
): InternalWrites {
  const unknownSet = set(row, {
    status: "unknown",
    raiseEpoch: true,
    reason,
    ...(extra.result === undefined ? {} : { result: extra.result }),
    audit: audit(row, "unknown", decider, reason, extra.refs),
  });
  const own = { outbox: [unknownSet] };
  const unattended = (code: string) => ({ unattended: [{ id: row.id, type: row.type, subject: row.subject, code }] });
  if (skipHooks !== undefined) return mergeWrites(own, unattended(skipHooks));
  const hook = registry.effect(row.type)?.onUnknown;
  if (hook === undefined) return mergeWrites(own, unattended("no_hook"));
  const unknownRow: OutboxRow = { ...row, status: "unknown", claimEpoch: row.claimEpoch + 1, reason };
  const run = guardHook(registry, ctx, own, () => hook(ctx, unknownRow));
  if (run.ok) return run.writes;
  const refusal = {
    entity: "outbox",
    id: row.id,
    decider: "code:store.outbox.hook_refused",
    refs: { type: row.type, hook: "onUnknown", code: run.code },
  };
  return mergeWrites(own, { audit: [refusal] }, unattended(run.code));
}

export type UnclearCause = "ambiguous" | "deadline" | "crash";

/**
 * The class rule for an `in_flight` row whose outcome the store cannot know. `skipHooks` (a refusal
 * code) leaves out the module's unknown hook (recovery's fallback when the hook's writes are refused).
 */
export function inFlightRule(
  registry: Registry,
  ctx: ReadContext,
  row: OutboxRow,
  cause: UnclearCause,
  skipHooks?: string,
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
      skipHooks,
    );
  }
  return toUnknown(registry, ctx, row, cause, "code:store.outbox.once_unknown", skipHooks);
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

/**
 * Apply the module's result hook with the accepted result. If it throws or its writes are refused,
 * the result cannot be interpreted: the row goes to `unknown` with its onUnknown hook instead.
 */
function withResultHook(
  registry: Registry,
  ctx: ReadContext,
  row: OutboxRow,
  own: InternalWrites,
  result: ExecutorResult,
) {
  const hook = registry.effect(row.type)?.onResult;
  if (hook === undefined) return own;
  const run = guardHook(registry, ctx, own, () => hook(ctx, row, result));
  if (run.ok) return run.writes;
  const value = result.kind === "completed" ? result.value : result.kind === "failed" ? result.error : undefined;
  return toUnknown(registry, ctx, row, "result_hook_refused", "code:store.outbox.result_hook_refused", undefined, {
    ...(value === undefined ? {} : { result: value }),
    refs: { kind: result.kind, code: run.code },
  });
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
      unattended: [{ id: row.id, type: row.type, subject: row.subject, code }],
    };
  };
}

/**
 * `outbox.acknowledge_unattended`: the owning module raised its owner-facing item for a hookless
 * unknown, so its durable marker is cleared (until then every start delivers it again).
 */
export function acknowledgeHandler(outboxId: EffectId): InternalHandler<{ readonly acknowledged: boolean }> {
  return (ctx) => {
    const marker = ctx.unattended(outboxId);
    if (marker === undefined) return { reject: failure("not_found", `no unattended marker for ${outboxId}`) };
    return {
      result: { acknowledged: true },
      acknowledged: [outboxId],
      audit: [
        {
          entity: "unattended",
          id: outboxId,
          from: "open",
          to: "acknowledged",
          decider: ctx.command.actor,
          refs: { code: marker.code },
        },
      ],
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
    return { result: { status: verdict.outcome }, outbox: [confirmedFact(row, verdict.outcome, verdict.ref)] };
  };
}

// An ordered journal consumer can commit the same confirmed fact atomically with its acknowledgement.
export function confirmedFact(row: OutboxRow, outcome: "done" | "failed", ref: string): OutboxSet {
  if (row.status !== "unknown") throw Error("expected unknown effect");
  const entry = audit(row, outcome, `resolver:${row.type}`, "fact_confirmed", { fact: ref });
  return set(row, { status: outcome, audit: entry });
}
