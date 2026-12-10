// Deterministic fakes of the kernel ports (ADR 0003 §2.4). Time moves only when a test calls
// `advance`; timers fire in due order at exactly their due time; randomness and ids come from a
// seed, so the same seed and the same calls give the same values.
import { toTimestamp, type Cancel } from "@talktalk/protocol";

import { ulidIdGen, type Clock, type IdGen, type Ports, type Random, type Scheduler } from "./ports.ts";

interface Timer {
  readonly due: number;
  readonly order: number;
  readonly callback: () => void;
  cancelled: boolean;
}

export interface FakeTime {
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  /** Move both clocks forward by `ms`, firing every timer that becomes due, in due order. */
  advance(ms: number): void;
  /** Move the wall clock only (a clock jump, or downtime between two processes). */
  jumpWall(ms: number): void;
  /** Timers scheduled and not yet fired or cancelled. */
  pending(): number;
  /** Advance to the next pending timer and fire it; false when none is pending. */
  advanceToNext(): boolean;
}

/**
 * Await `promise` while driving fake time: between macrotask turns (which flush every microtask),
 * advance to the next pending timer. For code that waits on the Scheduler (busy backoff, retries).
 */
export async function drive<T>(time: FakeTime, promise: Promise<T>, maxSteps = 10_000): Promise<T> {
  const state = { settled: false };
  promise.then(
    () => (state.settled = true),
    () => (state.settled = true),
  );
  for (let step = 0; step < maxSteps; step += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (state.settled) return promise;
    time.advanceToNext();
  }
  throw new Error(`drive: the promise did not settle within ${maxSteps} steps`);
}

export function createFakeTime(startWallMs = Date.UTC(2026, 11, 10, 9, 0, 0)): FakeTime {
  let wall = startWallMs;
  let mono = 0;
  let order = 0;
  const timers: Timer[] = [];

  const clock: Clock = {
    wallMs: () => wall,
    monotonicMs: () => mono,
    now: () => toTimestamp(wall),
  };

  const scheduler: Scheduler = {
    after(ms: number, callback: () => void): Cancel {
      const timer: Timer = { due: mono + Math.max(0, ms), order: order++, callback, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };

  const nextDue = (limit: number): Timer | undefined => {
    let best: Timer | undefined;
    for (const timer of timers) {
      if (timer.cancelled || timer.due > limit) continue;
      if (best === undefined || timer.due < best.due || (timer.due === best.due && timer.order < best.order)) {
        best = timer;
      }
    }
    return best;
  };

  return {
    clock,
    scheduler,
    advance(ms: number) {
      if (!(ms >= 0)) throw new RangeError("advance(ms) needs ms >= 0");
      const target = mono + ms;
      for (let timer = nextDue(target); timer !== undefined; timer = nextDue(target)) {
        wall += timer.due - mono;
        mono = timer.due;
        timer.cancelled = true;
        timers.splice(timers.indexOf(timer), 1);
        timer.callback();
      }
      wall += target - mono;
      mono = target;
    },
    jumpWall(ms: number) {
      wall += ms;
    },
    pending: () => timers.filter((timer) => !timer.cancelled).length,
    advanceToNext() {
      const next = nextDue(Number.POSITIVE_INFINITY);
      if (next === undefined) return false;
      this.advance(next.due - mono);
      return true;
    },
  };
}

/** sfc32 seeded from a 32-bit integer: fast, small state, good enough for test exploration. */
export function seededRandom(seed: number): Random {
  let a = 0x9e3779b9;
  let b = 0x243f6a88;
  let c = 0xb7e15162;
  let d = seed >>> 0;
  const nextUint = (): number => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return t >>> 0;
  };
  for (let i = 0; i < 12; i += 1) nextUint();
  return {
    next: () => nextUint() / 2 ** 32,
    bytes: (count) => Uint8Array.from({ length: count }, () => nextUint() & 0xff),
  };
}

/** Ids reproducible from `seed` and the fake clock. */
export function seededIdGen(seed: number, clock: Pick<Clock, "wallMs">): IdGen {
  return ulidIdGen(clock, seededRandom(seed));
}

export interface FakePorts extends Ports {
  readonly time: FakeTime;
}

export function fakePorts(seed = 1, startWallMs?: number): FakePorts {
  const time = createFakeTime(startWallMs);
  return {
    time,
    clock: time.clock,
    scheduler: time.scheduler,
    random: seededRandom(seed ^ 0x5bd1e995),
    ids: seededIdGen(seed, time.clock),
  };
}
