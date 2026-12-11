// Outbox worker (design.md D4, D7): claim → send gate (`in_flight` committed) → executor → result
// command `(outboxId, claimEpoch)`. The executor runs only after `in_flight` committed, so a crash
// in between is detectable as `unknown`. Deadlines raise the epoch; retries and probe backoff are
// driven by the Scheduler. Woken after commits that touch the outbox (never before them).
import type { Cancel } from "@talktalk/protocol";

import type { InternalHandler } from "./commit.ts";
import { isStoreError, type FailureCode } from "./errors.ts";
import { deadlineHandler, probeHandler, resultHandler, unrecordableHandler } from "./outbox-rules.ts";
import type { EffectView, ExecutorResult, ProbeOutcome } from "./registry.ts";
import type { Store } from "./store.ts";
import type { CommitOutcome, JsonValue, OutboxRow } from "./types.ts";

const DEFAULT_LEASE_MS = 30_000;

const view = (row: OutboxRow): EffectView => ({
  id: row.id,
  type: row.type,
  payload: row.payload,
  dedupeKey: row.dedupeKey,
  claimEpoch: row.claimEpoch,
  attempt: row.attempts,
});

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The only refusal meaning the outbox row itself moved on (a later epoch or another status): nothing
 * is left to record. Refused module-hook writes never surface here; the handlers route them to
 * `unknown` themselves.
 */
const MOVED_ON: ReadonlySet<FailureCode> = new Set(["stale_claim_epoch"]);
/** Failures that may pass: retry after a backoff. */
const TRANSIENT: ReadonlySet<FailureCode> = new Set(["store_busy", "store_unavailable"]);
const SETTLE_BASE_MS = 100;
const SETTLE_CAP_MS = 30_000;

interface Submission {
  readonly name: string;
  readonly args: JsonValue;
  readonly handler: InternalHandler<JsonValue>;
}

export class OutboxWorker {
  readonly id: string;
  readonly #store: Store;
  readonly #leaseMs: number;
  readonly #active = new Set<Promise<void>>();
  readonly #busy = new Set<string>();
  readonly #retries = new Set<() => void>();
  readonly #failures: unknown[] = [];
  #stopped = false;
  #wakePending = false;
  #nextWake: Cancel | undefined;
  #unsubscribe: (() => void) | undefined;

  constructor(store: Store, options: { readonly id: string; readonly leaseMs?: number }) {
    this.#store = store;
    this.id = options.id;
    this.#leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  }

  start(): void {
    this.#stopped = false;
    this.#unsubscribe ??= this.#store.onCommitted(() => this.wake());
    this.wake();
  }

  stop(): void {
    this.#stopped = true;
    for (const cancel of this.#retries) cancel();
    this.#retries.clear();
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#nextWake?.();
  }

  /** Schedule a drain on the next microtask (coalesced). */
  wake(): void {
    if (this.#wakePending || this.#stopped) return;
    this.#wakePending = true;
    queueMicrotask(() => {
      this.#wakePending = false;
      if (!this.#stopped) this.#track(this.drain());
    });
  }

  /** Unexpected errors of background work (bugs); expected store refusals are handled where they occur. */
  get failures(): readonly unknown[] {
    return this.#failures;
  }

  /** Resolves when no drain, execution, probe or result commit of this worker is pending. */
  async idle(): Promise<void> {
    while (this.#wakePending || this.#active.size > 0) {
      await Promise.allSettled(this.#active);
      await Promise.resolve();
    }
  }

  /** Start every runnable row: claimable pending rows with an executor, and due probes. */
  async drain(): Promise<void> {
    const store = this.#store;
    if (this.#stopped || store.health === "read_only") return;
    if (store.outbox.hasExpiredClaims()) {
      try {
        await store.outbox.expireLeases();
      } catch (error) {
        // Busy or read-only: the next drain retries; the store's health already says why.
        if (isStoreError(error, "store_busy") || isStoreError(error, "store_unavailable")) return;
        throw error;
      }
    }
    for (const row of store.outbox.claimable()) {
      if (this.#busy.has(row.id) || store.registry.executor(row.type) === undefined) continue;
      this.#track(this.#exclusive(row.id, () => this.#run(row)));
    }
    for (const row of store.outbox.probesDue()) {
      if (!this.#busy.has(row.id)) this.#track(this.#exclusive(row.id, () => this.#probe(row)));
    }
    this.#scheduleNext();
  }

  /** Run the probe of an `unknown` probeable row; only a confirmed fact changes it (to `done`). */
  async evaluateUnknown(row: OutboxRow): Promise<ProbeOutcome | undefined> {
    const probe = this.#store.registry.effect(row.type)?.probe;
    if (row.status !== "unknown" || probe === undefined) return undefined;
    const outcome = await this.#runProbe(row);
    if (outcome.kind === "confirmed")
      await this.#submit(
        `effect.probed`,
        { outboxId: row.id, claimEpoch: row.claimEpoch, outcome },
        probeHandler(this.#store.registry, row.id, row.claimEpoch, outcome),
      );
    return outcome;
  }

  /** Count `work` for idle(); a rejection is recorded in `failures`, never left unhandled. */
  #track(work: Promise<void>): void {
    const tracked: Promise<void> = work
      .catch((error: unknown) => {
        this.#failures.push(error);
      })
      .finally(() => this.#active.delete(tracked));
    this.#active.add(tracked);
  }

  async #exclusive(id: string, fn: () => Promise<void>): Promise<void> {
    this.#busy.add(id);
    try {
      await fn();
    } finally {
      this.#busy.delete(id);
      this.wake();
    }
  }

  #scheduleNext(): void {
    const due = this.#store.outbox.nextDueAt();
    this.#nextWake?.();
    this.#nextWake =
      due === undefined
        ? undefined
        : this.#store.ports.scheduler.after(due - this.#store.ports.clock.wallMs(), () => this.wake());
  }

  async #run(row: OutboxRow): Promise<void> {
    const { outbox, registry, ports } = this.#store;
    const epoch = await outbox.claim(row.id, this.id, this.#leaseMs);
    if (epoch === undefined || this.#stopped) return; // a claim of a stopped worker lapses with its lease
    const gate = await outbox.markInFlight(row.id, epoch, this.id);
    if (!gate.ok) return;
    const executor = registry.executor(row.type);
    const deadlineMs = registry.effect(row.type)?.deadlineMs ?? DEFAULT_LEASE_MS;
    const running: Promise<ExecutorResult> =
      executor === undefined
        ? Promise.resolve({ kind: "failed", error: "no executor registered" })
        : Promise.resolve()
            .then(async () => executor(view(gate.row)))
            .catch((error: unknown) => ({ kind: "ambiguous", detail: text(error) }));
    const expired = Promise.withResolvers<"deadline">();
    const cancel = ports.scheduler.after(deadlineMs, () => expired.resolve("deadline"));
    const first = await Promise.race([running, expired.promise]);
    cancel();
    const submitResult = (result: ExecutorResult) => (withheld: boolean) => {
      const recorded: ExecutorResult = withheld ? { kind: result.kind } : result;
      const args = { outboxId: row.id, claimEpoch: epoch, result: recorded };
      return { name: `effect.${result.kind}`, args, handler: resultHandler(registry, args) };
    };
    if (first !== "deadline") {
      await this.#settle(row.id, epoch, submitResult(first));
      return;
    }
    // The deadline raises the epoch and applies the class rule now; this run is fenced. A result
    // that arrives later is submitted under the old epoch and kept as evidence on the row.
    const args = { outboxId: row.id, claimEpoch: epoch };
    await this.#settle(row.id, epoch, () => ({
      name: "effect.deadline",
      args,
      handler: deadlineHandler(registry, row.id, epoch),
    }));
    void running.then((late) => {
      const build = submitResult(late)(false);
      this.#track(this.#submit(build.name, build.args, build.handler).then(() => undefined));
      return late;
    });
  }

  async #runProbe(row: OutboxRow): Promise<ProbeOutcome> {
    const probe = this.#store.registry.effect(row.type)?.probe;
    if (probe === undefined) return { kind: "probe_error", detail: "no probe registered" };
    try {
      return await probe.run(view(row));
    } catch (error) {
      return { kind: "probe_error", detail: text(error) };
    }
  }

  async #probe(row: OutboxRow): Promise<void> {
    if (this.#stopped) return;
    const outcome = await this.#runProbe(row);
    await this.#settle(row.id, row.claimEpoch, (withheld) => {
      const recorded: ProbeOutcome = withheld ? { kind: outcome.kind } : outcome;
      const args = { outboxId: row.id, claimEpoch: row.claimEpoch, outcome: recorded };
      return {
        name: "effect.probed",
        args,
        handler: probeHandler(this.#store.registry, row.id, row.claimEpoch, recorded),
      };
    });
  }

  /**
   * Commit a result or probe verdict until the row has moved on: a persist-filter refusal is
   * resubmitted with only the result kind; any other non-transient refusal records the row `unknown`
   * (`effect.unrecordable`); transient failures (busy, read-only) are retried after a backoff on the
   * Scheduler. The row never stays in flight unattended; a stopped worker leaves it to recovery.
   */
  async #settle(
    outboxId: OutboxRow["id"],
    claimEpoch: number,
    build: (withheld: boolean) => Submission,
    attempt = 0,
    withheld = false,
  ): Promise<void> {
    if (this.#stopped) return;
    const submission = build(withheld);
    const outcome = await this.#submit(submission.name, submission.args, submission.handler);
    if (outcome.ok || MOVED_ON.has(outcome.error.code)) return;
    if (outcome.error.code === "secret_in_payload" && !withheld) {
      await this.#settle(outboxId, claimEpoch, build, attempt, true);
      return;
    }
    if (!TRANSIENT.has(outcome.error.code)) {
      const args = { outboxId, claimEpoch, code: outcome.error.code };
      const fallback = await this.#submit(
        "effect.unrecordable",
        args,
        unrecordableHandler(outboxId, claimEpoch, args.code),
      );
      if (fallback.ok || MOVED_ON.has(fallback.error.code)) return;
    }
    this.#later(Math.min(SETTLE_CAP_MS, SETTLE_BASE_MS * 2 ** attempt), () =>
      this.#settle(outboxId, claimEpoch, build, attempt + 1, withheld),
    );
  }

  /** Run `work` after `ms` on the Scheduler; `stop()` cancels it. Not counted by `idle()` until it starts. */
  #later(ms: number, work: () => Promise<void>): void {
    const cancel = this.#store.ports.scheduler.after(ms, () => {
      this.#retries.delete(cancel);
      this.#track(work());
    });
    this.#retries.add(cancel);
  }

  async #submit(
    name: string,
    args: Parameters<Store["commitInternal"]>[0]["args"],
    handler: Parameters<Store["commitInternal"]>[1],
  ): Promise<CommitOutcome<JsonValue>> {
    const store = this.#store;
    return store.commitInternal(
      { commandId: store.ports.ids.id("cmd"), name, args, actor: `code:outbox.worker:${this.id}` },
      handler,
    );
  }
}
