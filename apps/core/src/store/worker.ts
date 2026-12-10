// Outbox worker (design.md D4, D7): claim → send gate (`in_flight` committed) → executor → result
// command `(outboxId, claimEpoch)`. The executor runs only after `in_flight` committed, so a crash
// in between is detectable as `unknown`. Deadlines raise the epoch; retries and probe backoff are
// driven by the Scheduler. Woken after commits that touch the outbox (never before them).
import type { Cancel } from "@talktalk/protocol";

import { deadlineHandler, probeHandler, resultHandler } from "./outbox-rules.ts";
import type { EffectView, ExecutorResult, ProbeOutcome } from "./registry.ts";
import type { Store } from "./store.ts";
import type { OutboxRow } from "./types.ts";

export const DEFAULT_LEASE_MS = 30_000;

const view = (row: OutboxRow): EffectView => ({
  id: row.id,
  type: row.type,
  payload: row.payload,
  dedupeKey: row.dedupeKey,
  claimEpoch: row.claimEpoch,
  attempt: row.attempts,
});

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class OutboxWorker {
  readonly id: string;
  readonly #store: Store;
  readonly #leaseMs: number;
  readonly #active = new Set<Promise<void>>();
  readonly #busy = new Set<string>();
  #wakePending = false;
  #nextWake: Cancel | undefined;
  #unsubscribe: (() => void) | undefined;

  constructor(store: Store, options: { readonly id: string; readonly leaseMs?: number }) {
    this.#store = store;
    this.id = options.id;
    this.#leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  }

  start(): void {
    this.#unsubscribe ??= this.#store.onCommitted(() => this.wake());
    this.wake();
  }

  stop(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#nextWake?.();
  }

  /** Schedule a drain on the next microtask (coalesced). */
  wake(): void {
    if (this.#wakePending) return;
    this.#wakePending = true;
    queueMicrotask(() => {
      this.#wakePending = false;
      this.#track(this.drain());
    });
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
    if (store.health === "read_only") return;
    const now = store.ports.clock.wallMs();
    if (store.outbox.rows().some((row) => row.status === "claimed" && (row.leaseUntil ?? 0) < now)) {
      await store.outbox.expireLeases();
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

  #track(work: Promise<void>): void {
    this.#active.add(work);
    void work.then(() => this.#active.delete(work));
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
    const now = this.#store.ports.clock.wallMs();
    const waiting = this.#store.outbox
      .rows()
      .filter(
        (row) =>
          (row.status === "pending" || (row.status === "in_flight" && row.phase === "probe")) && row.nextAt > now,
      )
      .map((row) => row.nextAt);
    this.#nextWake?.();
    this.#nextWake =
      waiting.length === 0
        ? undefined
        : this.#store.ports.scheduler.after(Math.min(...waiting) - now, () => this.wake());
  }

  async #run(row: OutboxRow): Promise<void> {
    const { outbox, registry, ports } = this.#store;
    const epoch = await outbox.claim(row.id, this.id, this.#leaseMs);
    if (epoch === undefined) return;
    const gate = await outbox.markInFlight(row.id, epoch, this.id);
    if (!gate.ok) return;
    const executor = registry.executor(row.type);
    const deadlineMs = registry.effect(row.type)?.deadlineMs ?? DEFAULT_LEASE_MS;
    let finished = false;
    const cancel = ports.scheduler.after(deadlineMs, () => {
      if (finished) return;
      this.#track(
        this.#submit(
          "effect.deadline",
          { outboxId: row.id, claimEpoch: epoch },
          deadlineHandler(registry, row.id, epoch),
        ),
      );
    });
    let result: ExecutorResult;
    try {
      result =
        executor === undefined ? { kind: "failed", error: "no executor registered" } : await executor(view(gate.row));
    } catch (error) {
      result = { kind: "ambiguous", detail: text(error) };
    }
    finished = true;
    cancel();
    const args = { outboxId: row.id, claimEpoch: epoch, result };
    await this.#submit(`effect.${result.kind}`, args, resultHandler(registry, args));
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
    const outcome = await this.#runProbe(row);
    const args = { outboxId: row.id, claimEpoch: row.claimEpoch, outcome };
    await this.#submit("effect.probed", args, probeHandler(this.#store.registry, row.id, row.claimEpoch, outcome));
  }

  async #submit(
    name: string,
    args: Parameters<Store["commitInternal"]>[0]["args"],
    handler: Parameters<Store["commitInternal"]>[1],
  ): Promise<void> {
    const store = this.#store;
    await store.commitInternal(
      { commandId: store.ports.ids.id("cmd"), name, args, actor: `code:outbox.worker:${this.id}` },
      handler,
    );
  }
}
