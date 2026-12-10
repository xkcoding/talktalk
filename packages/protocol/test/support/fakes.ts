// Fakes for the client library tests: a frame port, a scheduler with virtual time, and helpers.
import {
  encodeUlid,
  toTimestamp,
  type Cancel,
  type Clock,
  type CloseReason,
  type FramePort,
  type IdSource,
  type Scheduler,
} from "../../src/index.ts";

interface Timer {
  readonly at: number;
  readonly order: number;
  readonly callback: () => void;
  cancelled: boolean;
}

export class FakeScheduler implements Scheduler {
  now = 0;
  #timers: Timer[] = [];
  #order = 0;

  after(ms: number, callback: () => void): Cancel {
    const timer: Timer = { at: this.now + ms, order: (this.#order += 1), callback, cancelled: false };
    this.#timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  }

  /** Delays (from now) of the live timers, soonest first. */
  pending(): number[] {
    return this.#live()
      .map((timer) => timer.at - this.now)
      .toSorted((a, b) => a - b);
  }

  /** Run every timer due within `ms`, in time order, then set the time to now + ms. */
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const next = this.#live()
        .filter((timer) => timer.at <= end)
        .toSorted((a, b) => a.at - b.at || a.order - b.order)[0];
      if (next === undefined) break;
      next.cancelled = true;
      this.now = next.at;
      next.callback();
    }
    this.now = end;
  }

  #live(): Timer[] {
    this.#timers = this.#timers.filter((timer) => !timer.cancelled);
    return this.#timers;
  }
}

export const fakeClock = (scheduler: FakeScheduler): Clock => ({
  now: () => toTimestamp(1_765_000_000_000 + scheduler.now),
});

export function counterIds(): IdSource {
  let next = 0;
  return { next: () => encodeUlid((next += 1), new Uint8Array(10)) };
}

type Frame = Record<string, unknown>;
const isFrame = (value: unknown): value is Frame =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class FakePort implements FramePort {
  /** Outcome of the next `open()` calls (default: connect). */
  outcomes: ("ok" | CloseReason)[] = [];
  /** Every frame the client sent, parsed. */
  readonly sent: Frame[] = [];
  opens = 0;
  closes = 0;
  connected = false;
  /** Called after each sent frame (a fake core). */
  onSend: (frame: Frame) => void = () => undefined;
  #frame: (frame: string) => void = () => undefined;
  #close: (reason: CloseReason) => void = () => undefined;

  open(): Promise<void> {
    this.opens += 1;
    const outcome = this.outcomes.shift() ?? "ok";
    if (outcome === "ok") {
      this.connected = true;
      return Promise.resolve();
    }
    this.#close(outcome);
    return Promise.reject(new Error(outcome));
  }

  send(text: string): void {
    if (!this.connected) throw new Error("send on a closed port");
    if (!text.endsWith("\n") || text.indexOf("\n") !== text.length - 1) throw new Error("not one frame");
    const frame: unknown = JSON.parse(text);
    if (!isFrame(frame)) throw new Error("frame is not an object");
    this.sent.push(frame);
    this.onSend(frame);
  }

  onFrame(callback: (frame: string) => void): void {
    this.#frame = callback;
  }

  onClose(callback: (reason: CloseReason) => void): void {
    this.#close = callback;
  }

  close(): void {
    this.connected = false;
    this.closes += 1;
  }

  deliver(frame: unknown): void {
    this.#frame(JSON.stringify(frame));
  }

  deliverRaw(line: string): void {
    this.#frame(line);
  }

  /** The peer closed the connection. */
  drop(reason: CloseReason = "closed"): void {
    this.connected = false;
    this.#close(reason);
  }

  types(from = 0): unknown[] {
    return this.sent.slice(from).map((frame) => frame["type"]);
  }
}

/** Let `open()` promise callbacks run (no wall clock involved). */
export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}
