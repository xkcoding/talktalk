// Deterministic ports for fake agents (ADR 0003 §2.4): virtual time, a recording write gate, an
// event log with ordering gates, and builders. No wall clock, no timers, no polling.
import {
  encodeUlid,
  newId,
  toTimestamp,
  type Cancel,
  type Clock,
  type IdPrefix,
  type Id,
  type Scheduler,
} from "../../../../packages/protocol/src/index.ts";
import type {
  AgentEvent,
  AttemptRef,
  EffectContext,
  EventType,
  InstanceConfig,
  SessionIdentity,
  WritePort,
  WriteReceipt,
} from "./contract.ts";

/** One write offered to the gate, its outcome, and how many events had been observed before it. */
export interface WriteAttempt {
  readonly line: string;
  readonly ctx: EffectContext;
  readonly outcome: "written" | "refused" | "unknown";
  readonly afterEvents: number;
}

interface Timer {
  readonly at: number;
  readonly order: number;
  readonly callback: () => void;
  cancelled: boolean;
}

/** Scheduler with virtual time: callbacks run only inside `advance()`. */
export class VirtualScheduler implements Scheduler {
  now = 0;
  #timers: Timer[] = [];
  #order = 0;
  #onPending: (() => void)[] = [];

  after(ms: number, callback: () => void): Cancel {
    const timer: Timer = { at: this.now + ms, order: (this.#order += 1), callback, cancelled: false };
    this.#timers.push(timer);
    for (const resolve of this.#onPending.splice(0)) resolve();
    return () => {
      timer.cancelled = true;
    };
  }

  pending(): number {
    return this.#timers.filter((timer) => !timer.cancelled).length;
  }

  /** Resolves once at least one timer is registered (a gate, not a poll). */
  whenPending(): Promise<void> {
    if (this.pending() > 0) return Promise.resolve();
    return new Promise((resolve) => this.#onPending.push(resolve));
  }

  /** Runs every timer due within `ms` in time order, then sets the time to now + ms. */
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      this.#timers = this.#timers.filter((timer) => !timer.cancelled);
      const next = this.#timers
        .filter((timer) => timer.at <= end)
        .toSorted((a, b) => a.at - b.at || a.order - b.order)[0];
      if (next === undefined) break;
      next.cancelled = true;
      this.now = next.at;
      next.callback();
    }
    this.now = end;
  }
}

const EPOCH_MS = 1_765_000_000_000;

export const virtualClock = (scheduler: VirtualScheduler): Clock => ({
  now: () => toTimestamp(EPOCH_MS + scheduler.now),
});

/** A write gate that records every line it admits and can be told to refuse or fail the next one. */
export class RecordingWritePort implements WritePort {
  /** Lines the gate admitted. */
  readonly writes: { readonly line: string; readonly ctx: EffectContext }[] = [];
  /** Every attempt with its outcome, ordered against the events observed before it. */
  readonly attempts: WriteAttempt[] = [];
  readonly #next: (WriteReceipt | "throw")[] = [];
  #seen: () => number = () => 0;

  /** Supplies the number of events observed so far (wired by startRun). */
  observe(seen: () => number): this {
    this.#seen = seen;
    return this;
  }

  /** Queue the outcome of the next write: a refusal receipt, or `throw` for an unknown outcome. */
  queue(outcome: WriteReceipt | "throw"): this {
    this.#next.push(outcome);
    return this;
  }

  write(line: string, ctx: EffectContext): Promise<WriteReceipt> {
    const outcome = this.#next.shift() ?? { written: true };
    const result = outcome === "throw" ? "unknown" : outcome.written ? "written" : "refused";
    this.attempts.push({ line, ctx, outcome: result, afterEvents: this.#seen() });
    if (outcome === "throw") return Promise.reject(new Error("lane host connection lost mid-write"));
    if (outcome.written) this.writes.push({ line, ctx });
    return Promise.resolve(outcome);
  }

  /** Written frames, parsed. */
  frames(): unknown[] {
    return this.writes.map((write): unknown => JSON.parse(write.line));
  }
}

/** A write gate whose outcomes the test releases later, one per pending write, in order. */
export class HeldWritePort implements WritePort {
  readonly #pending: PromiseWithResolvers<WriteReceipt>[] = [];
  /** When set, later writes are admitted at once. */
  autoRelease = false;

  write(): Promise<WriteReceipt> {
    if (this.autoRelease) return Promise.resolve({ written: true });
    const held = Promise.withResolvers<WriteReceipt>();
    this.#pending.push(held);
    return held.promise;
  }

  release(receipt: WriteReceipt): void {
    this.#pending.shift()?.resolve(receipt);
  }

  /** The oldest pending write fails: its outcome is unknown. */
  fail(): void {
    this.#pending.shift()?.reject(new Error("lane host connection lost mid-write"));
  }
}

/** Collects a session's events; `until` registers a gate before the action that triggers it. */
export class EventLog {
  readonly events: AgentEvent[] = [];
  #waiters: { readonly test: (event: AgentEvent) => boolean; readonly resolve: (event: AgentEvent) => void }[] = [];

  readonly push = (event: AgentEvent): void => {
    this.events.push(event);
    const ready = this.#waiters.filter((waiter) => waiter.test(event));
    this.#waiters = this.#waiters.filter((waiter) => !ready.includes(waiter));
    for (const waiter of ready) waiter.resolve(event);
  };

  until(test: EventType | ((event: AgentEvent) => boolean)): Promise<AgentEvent> {
    const match = typeof test === "string" ? (event: AgentEvent) => event.type === test : test;
    const seen = this.events.find(match);
    if (seen !== undefined) return Promise.resolve(seen);
    return new Promise((resolve) => this.#waiters.push({ test: match, resolve }));
  }

  types(): EventType[] {
    return this.events.map((event) => event.type);
  }
}

/** Deterministic ULID bodies: 1, 2, 3, … */
export function counterIds(start = 0): { next(): string } {
  let next = start;
  return { next: () => encodeUlid((next += 1), new Uint8Array(10)) };
}

const ids = counterIds(1000);
const testId = <P extends IdPrefix>(prefix: P): Id<P> => newId(prefix, ids);

export function testIdentity(overrides: Partial<SessionIdentity> = {}): SessionIdentity {
  return {
    taskId: testId("task"),
    attemptId: testId("attempt"),
    generation: 1,
    laneId: testId("lane"),
    instanceId: testId("agent"),
    connEpoch: 1,
    ...overrides,
  };
}

export function testInstance(identity: SessionIdentity, overrides: Partial<InstanceConfig> = {}): InstanceConfig {
  return { instanceId: identity.instanceId, driver: "fake", executablePath: "/opt/fake/bin/fake-agent", ...overrides };
}

/** The caller's effect context for `identity`; override any field to build a stale one. */
export function effectContext(identity: SessionIdentity, overrides: Partial<EffectContext> = {}): EffectContext {
  const attempt: AttemptRef = {
    taskId: identity.taskId,
    attemptId: identity.attemptId,
    generation: identity.generation,
  };
  return {
    outboxId: testId("effect"),
    claimEpoch: 1,
    attempt,
    laneId: identity.laneId,
    connEpoch: identity.connEpoch,
    preconditions: { controlVersion: 1, attemptGeneration: identity.generation, mandateVersion: 1 },
    ...overrides,
  };
}
