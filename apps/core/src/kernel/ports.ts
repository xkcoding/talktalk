// Kernel ports (ADR 0003 §2.4, change core-store-outbox): core code reads wall time, monotonic
// time, timers, randomness and ids only through these injected ports. They extend the client
// library's `Clock` / `Scheduler` / `IdSource` shapes from @talktalk/protocol (C0 design D10).
import {
  encodeUlid,
  newId,
  toTimestamp,
  type Cancel,
  type Clock as ProtocolClock,
  type Id,
  type IdPrefix,
  type IdSource,
  type Scheduler as ProtocolScheduler,
} from "@talktalk/protocol";

export interface Clock extends ProtocolClock {
  /** Wall-clock epoch milliseconds (persisted deadlines, timestamps). */
  wallMs(): number;
  /** Monotonic milliseconds since an arbitrary origin (in-process durations). */
  monotonicMs(): number;
}

/** Runs a callback after a monotonic delay; `Cancel` stops it if it has not run yet. */
export type Scheduler = ProtocolScheduler;

export interface Random {
  /** Uniform float in [0, 1). */
  next(): number;
  /** `count` uniformly random bytes. */
  bytes(count: number): Uint8Array;
}

/** Ids `<prefix>_<ULID>`; `next()` returns a bare ULID body (the protocol `IdSource`). */
export interface IdGen extends IdSource {
  id<P extends IdPrefix>(prefix: P): Id<P>;
}

export interface Ports {
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly random: Random;
  readonly ids: IdGen;
}

/** An `IdGen` that encodes the clock's wall time and the random port into ULIDs. */
export function ulidIdGen(clock: Pick<Clock, "wallMs">, random: Random): IdGen {
  const next = (): string => encodeUlid(clock.wallMs(), random.bytes(10));
  return { next, id: (prefix) => newId(prefix, { next }) };
}

// ─── Production implementations (the only place core code touches the platform's time) ───

const systemClock: Clock = {
  wallMs: () => Date.now(),
  monotonicMs: () => performance.now(),
  now: () => toTimestamp(Date.now()),
};

const systemScheduler: Scheduler = {
  after(ms: number, callback: () => void): Cancel {
    const deadline = systemClock.monotonicMs() + Math.max(0, Number.isNaN(ms) ? 0 : ms);
    let cancelled = false;
    let handle: ReturnType<typeof setTimeout>;
    const arm = () => {
      const remaining = deadline - systemClock.monotonicMs();
      // Native timers truncate to signed int32; overflow otherwise fires after 1 ms.
      handle = setTimeout(tick, Math.min(2 ** 31 - 1, Math.max(0, Math.ceil(remaining))));
    };
    const tick = () => {
      if (cancelled) return;
      if (systemClock.monotonicMs() < deadline) arm();
      else callback();
    };
    arm();
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  },
};

const systemRandom: Random = {
  next: () => (crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) / 2 ** 32,
  bytes: (count) => crypto.getRandomValues(new Uint8Array(count)),
};

export function systemPorts(): Ports {
  return {
    clock: systemClock,
    scheduler: systemScheduler,
    random: systemRandom,
    ids: ulidIdGen(systemClock, systemRandom),
  };
}
