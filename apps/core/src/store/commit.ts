// One transaction per command (design.md D1; INV-STORE-001, INV-STORE-010): receipt lookup →
// handler (pure, reads only) → validation → persist filters → receipt insert → state rows with
// version CAS → audit rows → supersede → outbox rows → timers / leases. Runs inside
// `Writer.run`; the caller publishes and wakes workers only after the transaction committed.
import { createHash } from "node:crypto";

import type { Id, IdPrefix } from "@talktalk/protocol";

import { failure, StoreError, type Failure } from "./errors.ts";
import { findSecret } from "./persist-filter.ts";
import { isRecord, parseJson } from "./record.ts";
import type { Registry } from "./registry.ts";
import { createContext } from "./rows.ts";
import { canonicalJson, type Sql } from "./sql.ts";
import type { Accepted, Command, CommitOutcome, HandlerContext, JsonValue, Rejected } from "./types.ts";
import { validateWrites } from "./validate.ts";
import { applyWrites, insertAudit, type Applied, type InternalWrites, type WriteScope } from "./writes.ts";

/** Store-internal handlers may attach writes to a rejection (audit rows, late-result evidence). */
export type InternalDecision<R extends JsonValue> =
  | (Accepted<R> & InternalWrites)
  | (Rejected & { readonly record?: InternalWrites });
export type InternalHandler<R extends JsonValue> = (ctx: HandlerContext) => InternalDecision<R>;

export interface CommandEnv {
  readonly sql: Sql;
  readonly registry: Registry;
  readonly nowMs: number;
  readonly at: string;
  readonly newId: <P extends IdPrefix>(prefix: P) => Id<P>;
  readonly bootId: string | null;
}

export interface CommandRun<R extends JsonValue> {
  readonly outcome: CommitOutcome<R>;
  readonly applied?: Applied;
}

/**
 * A receipt holds exactly what this command's handler returned the first time (same `commandId`,
 * same payload digest), so the recorded JSON is that handler's result type `R`.
 */
function isResultOf<R extends JsonValue>(_handler: InternalHandler<R>, _value: JsonValue): _value is R {
  return true;
}

function isFailure(value: JsonValue): value is JsonValue & Failure {
  return isRecord(value) && typeof value["code"] === "string" && typeof value["message"] === "string";
}

export function commandDigest(command: Command): string {
  return createHash("sha256")
    .update(canonicalJson({ name: command.name, args: command.args, actor: command.actor }))
    .digest("hex");
}

function secretIn(registry: Registry, command: Command, decision: InternalDecision<JsonValue>): string | undefined {
  const filters = registry.persistFilters();
  const receipt = findSecret(filters, { name: command.name, actor: command.actor }, "receipt");
  if (receipt !== undefined) return receipt;
  if ("reject" in decision)
    return findSecret(filters, decision.reject, "reject") ?? findSecret(filters, decision.record, "");
  const { result, ...writes } = decision;
  return findSecret(filters, result, "result") ?? findSecret(filters, writes, "");
}

function callHandler<R extends JsonValue>(handler: InternalHandler<R>, ctx: HandlerContext): InternalDecision<R> {
  try {
    return handler(ctx);
  } catch (error) {
    if (error instanceof StoreError) throw error;
    const text = error instanceof Error ? error.message : String(error);
    throw new StoreError(
      "handler_failed",
      `${ctx.command.name}: handler threw: ${text}`,
      { command: ctx.command.name },
      { cause: error },
    );
  }
}

/** The body of a command transaction. Throws for refusals that must leave no trace. */
export function runCommand<R extends JsonValue>(
  env: CommandEnv,
  command: Command,
  handler: InternalHandler<R>,
): CommandRun<R> {
  const scope: WriteScope = { ...env, commandId: command.commandId, actor: command.actor };
  const digest = commandDigest(command);
  const existing = env.sql.get(
    "SELECT digest, ok, result FROM receipts WHERE command_id = ?",
    command.commandId,
  );
  if (existing !== undefined) {
    if (existing.str("digest") === digest) {
      const recorded = parseJson(existing.str("result"));
      if (existing.num("ok") === 1 && isResultOf(handler, recorded)) return { outcome: { ok: true, value: recorded, duplicate: true } };
      if (isFailure(recorded)) return { outcome: { ok: false, error: recorded, duplicate: true } };
      throw new StoreError("handler_failed", `receipt ${command.commandId} holds an unreadable result`);
    }
    insertAudit(scope, {
      entity: "command",
      id: command.commandId,
      decider: "code:store.receipts",
      refs: { conflict: "command_id_reused", name: command.name },
    });
    const error = failure(
      "command_id_conflict",
      `command id ${command.commandId} was already used with a different payload`,
      {
        commandId: command.commandId,
      },
    );
    return { outcome: { ok: false, error, duplicate: false } };
  }

  const ctx = createContext(env, command);
  const decision = callHandler(handler, ctx);
  const writes: InternalWrites = "reject" in decision ? (decision.record ?? {}) : decision;
  const refused = validateWrites(ctx, writes);
  const secretAt = secretIn(env.registry, command, decision);
  if (secretAt !== undefined) {
    insertAudit(scope, {
      entity: "command",
      id: command.commandId,
      decider: "code:store.persist_filter",
      refs: { refused: "secret_in_payload", field: secretAt, name: command.name },
    });
    const error = failure("secret_in_payload", `refused to persist a secret in ${secretAt}`, { field: secretAt });
    return { outcome: { ok: false, error, duplicate: false } };
  }

  const reject = "reject" in decision ? decision.reject : refused;
  const receipt = (ok: boolean, result: unknown) =>
    env.sql.write(
      "receipt.insert",
      "INSERT INTO receipts (command_id, name, actor, digest, ok, result, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      command.commandId,
      command.name,
      command.actor,
      digest,
      ok ? 1 : 0,
      JSON.stringify(result ?? null),
      env.at,
    );
  if (reject !== undefined) {
    receipt(false, reject);
    const applied = refused === undefined ? applyWrites(scope, writes) : undefined;
    return { outcome: { ok: false, error: reject, duplicate: false }, ...(applied === undefined ? {} : { applied }) };
  }
  if ("reject" in decision) throw new StoreError("handler_failed", "unreachable: rejection without failure");
  receipt(true, decision.result);
  const applied = applyWrites(scope, decision);
  return { outcome: { ok: true, value: decision.result, duplicate: false }, applied };
}
