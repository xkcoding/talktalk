import type { RequestKey } from "@talktalk/protocol";

import {
  checkOrigin,
  refuse,
  requestStateOk,
  type EffectContext,
  type OpResult,
  type SessionIdentity,
  type WriteAccepted,
} from "../contract.ts";
import { validJournalSource } from "./journal-rpc.ts";
import { terminalRequest, resolutionEvent } from "./request-observations.ts";
import type { HostWriteEvidence, RequestEntry, ResponseIntent } from "./request-state.ts";
import type { CodexRequests } from "./requests.ts";

export type ResponseReceipt =
  | { readonly written: true; readonly evidence: HostWriteEvidence }
  | { readonly written: false };
export interface ResponsePorts {
  /** C13/C9 checks authoritative current claim, versions, sending state and authorized decision. */
  current(entry: RequestEntry, ctx: EffectContext): Promise<boolean>;
  /** C7 must repeat the fence atomically with writing; never queue after accepting this check.
   * Returns positive evidence only after its nonsecret write record is durably ordered in the journal. */
  write(entry: RequestEntry, ctx: EffectContext): Promise<ResponseReceipt>;
}

function validEvidence(
  proof: HostWriteEvidence,
  entry: RequestEntry,
  ctx: EffectContext,
  identity: SessionIdentity,
): boolean {
  return (
    proof.requestKey === entry.requestKey &&
    proof.outboxId === ctx.outboxId &&
    proof.claimEpoch === ctx.claimEpoch &&
    proof.requestVersion === entry.requestVersion &&
    validJournalSource(proof.source, identity) &&
    validJournalSource(entry.openedAt, identity) &&
    proof.source.journalOffset > entry.openedAt.journalOffset
  );
}

/** No decision policy or retries here. Persist the queued/sending fence before any response bytes. */
export class CodexResolution {
  readonly #book: CodexRequests;
  readonly #identity: SessionIdentity;
  readonly #ports: ResponsePorts;
  constructor(book: CodexRequests, identity: SessionIdentity, ports: ResponsePorts) {
    this.#book = book;
    this.#identity = structuredClone(identity);
    this.#ports = ports;
  }

  async queue(
    key: RequestKey,
    version: number,
    decision: ResponseIntent,
    ctx: EffectContext,
  ): Promise<OpResult<RequestEntry>> {
    const context = structuredClone(ctx);
    const origin = checkOrigin(this.#identity, context);
    if (origin !== undefined) return { ok: false, refusal: { ...origin, requestKey: key } };
    if (
      context.preconditions.requestKey !== key ||
      !requestStateOk(decision === "answers" ? "question" : "approval", context) ||
      !Number.isSafeInteger(context.claimEpoch) ||
      context.claimEpoch < 0
    )
      return refuse("invalid_origin", "request_send_precondition", key);
    if (decision !== "accept" && decision !== "decline" && decision !== "answers")
      return refuse("unsupported", "request_decision_unsupported", key);
    return this.#book.transition(key, version, (entry) => {
      if (
        this.#book
          .snapshot()
          .requests.some(
            (other) => other.effect?.outboxId === context.outboxId || other.refusedEffects?.includes(context.outboxId),
          )
      )
        return refuse("invalid_origin", "response_effect_reused", key);
      if ((entry.method === "item/tool/requestUserInput") !== (decision === "answers"))
        return refuse("unsupported", "response_kind_mismatch", key);
      return entry.state !== "open"
        ? refuse("invalid_origin", "request_not_open", key)
        : { ok: true, value: { ...entry, state: "queued", effect: context, authorizedDecision: decision } };
    });
  }

  async send(key: RequestKey, version: number): Promise<OpResult<WriteAccepted>> {
    const queued = this.#book.lookup(key),
      ctx = queued?.effect;
    if (queued === undefined || queued.state !== "queued" || queued.requestVersion !== version || ctx === undefined)
      return refuse("invalid_origin", "response_not_queued", key);
    let current: boolean;
    try {
      current = await this.#ports.current(structuredClone(queued), structuredClone(ctx));
    } catch {
      await this.#reopen(key, version);
      return refuse("not_ready", "current_response_gate_failed", key);
    }
    if (!current) {
      await this.#reopen(key, version);
      return refuse("invalid_origin", "response_gate_stale", key);
    }
    const sending = await this.#book.transition(key, version, (entry) =>
      entry.state !== "queued"
        ? refuse("invalid_origin", "request_not_queued", key)
        : { ok: true, value: { ...entry, state: "sending" } },
    );
    if (!sending.ok) return sending;
    this.#book.writing(key, true);
    // A crash/exception after this durable transition is uncertain, never automatically retryable.
    try {
      const receipt = await this.#ports.write(structuredClone(sending.value), structuredClone(ctx));
      if (receipt.written && !validEvidence(receipt.evidence, sending.value, ctx, this.#identity))
        return refuse("protocol_error", "response_write_evidence_invalid", key);
      const latest = this.#book.lookup(key);
      if (latest === undefined) return refuse("not_ready", "response_mapping_lost", key);
      if (latest.resolvedAt !== undefined && latest.state === "sending") {
        const settled = await this.#book.transition(
          key,
          latest.requestVersion,
          (entry) => ({
            ok: true,
            value: {
              ...entry,
              state: !receipt.written
                ? "cleared"
                : receipt.evidence.source.kind === "journal" &&
                    entry.resolvedAt?.kind === "journal" &&
                    receipt.evidence.source.journalOffset < entry.resolvedAt.journalOffset
                  ? "answered"
                  : "ambiguous",
              ...(receipt.written ? { writeEvidence: receipt.evidence } : {}),
            },
          }),
          resolutionEvent,
        );
        if (!settled.ok) return settled;
      }
      if (!receipt.written && !terminalRequest(latest)) {
        await this.#reopen(key, latest.requestVersion);
        return refuse("invalid_origin", "host_response_refused", key);
      }
      if (!terminalRequest(latest) && latest.resolvedAt === undefined) {
        const recorded = await this.#book.transition(key, latest.requestVersion, (entry) =>
          entry.state !== "sending"
            ? refuse("invalid_origin", "response_state_changed", key)
            : {
                ok: true,
                value: {
                  ...entry,
                  state: receipt.written ? "written" : "not_written",
                  ...(receipt.written ? { writeEvidence: receipt.evidence } : {}),
                },
              },
        );
        if (!recorded.ok) return recorded;
      }
      return receipt.written
        ? { ok: true, value: { delivery: "accepted_locally", outboxId: ctx.outboxId } }
        : refuse("invalid_origin", "host_response_refused", key);
    } catch {
      return refuse("transport_lost", "response_write_unknown", key);
    } finally {
      this.#book.writing(key, false);
      const unresolved = this.#book.lookup(key);
      if (unresolved?.state === "sending" && unresolved.resolvedAt !== undefined)
        await this.#book.transition(
          key,
          unresolved.requestVersion,
          (entry) => ({ ok: true, value: { ...entry, state: "ambiguous" } }),
          resolutionEvent,
        );
    }
  }

  async #reopen(key: RequestKey, version: number): Promise<void> {
    await this.#book.transition(key, version, (entry) => {
      if (entry.state !== "queued" && entry.state !== "sending")
        return refuse("invalid_origin", "response_state_changed", key);
      const { effect, authorizedDecision: _decision, writeEvidence: _proof, ...rest } = entry;
      return {
        ok: true,
        value: {
          ...rest,
          state: "open",
          refusedEffects: [...(entry.refusedEffects ?? []), ...(effect ? [effect.outboxId] : [])],
        },
      };
    });
  }
}
