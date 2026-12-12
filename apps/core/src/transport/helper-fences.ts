import type { IdSource } from "@talktalk/protocol";

export interface HelperConnection {
  /** Core-issued opaque identity, never the client-supplied connEpoch. */
  readonly id: string;
  current(): boolean;
  close(): void;
}

interface OrderedWork {
  started: boolean;
  detach(): void;
  run(): Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
}

/** One active connection per authenticated lane, shared by the endpoint authenticator. */
export class HelperConnections {
  readonly #active = new Map<string, { id: string; disconnect(): void }>();
  readonly #ids: IdSource;
  readonly #ordered = new Map<string, OrderedWork[]>();
  readonly #calls = new Map<string, Set<string>>();
  constructor(ids: IdSource) {
    this.#ids = ids;
  }
  reserve(laneId: string, callId: string): { release(): void } | "conflict" | "unavailable" {
    let calls = this.#calls.get(laneId);
    if (calls?.has(callId)) return "conflict";
    if (calls && calls.size >= 32) return "unavailable";
    if (!calls) {
      calls = new Set();
      this.#calls.set(laneId, calls);
    }
    const reserved = calls;
    reserved.add(callId);
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        reserved.delete(callId);
        if (!reserved.size) this.#calls.delete(laneId);
      },
    };
  }

  ordered(laneId: string, run: () => Promise<void>, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let queue = this.#ordered.get(laneId);
      if (!queue) {
        queue = [];
        this.#ordered.set(laneId, queue);
      }
      const waiting = queue;
      const work: OrderedWork = {
        run,
        resolve,
        reject,
        started: false,
        detach: () => signal.removeEventListener("abort", abort),
      };
      const abort = () => {
        if (work.started) return;
        const index = waiting.indexOf(work);
        if (index >= 0) waiting.splice(index, 1);
        work.detach();
        resolve();
      };
      signal.addEventListener("abort", abort, { once: true });
      queue.push(work);
      if (queue.length === 1) void this.#drain(laneId, queue);
    });
  }

  async #drain(laneId: string, queue: OrderedWork[]): Promise<void> {
    while (queue.length) {
      const next = queue[0];
      if (!next) break;
      next.started = true;
      next.detach();
      try {
        await next.run();
        next.resolve();
      } catch (error) {
        next.reject(error);
      }
      queue.shift();
    }
    this.#ordered.delete(laneId);
  }

  claim(laneId: string, disconnect: () => void): HelperConnection {
    const previous = this.#active.get(laneId);
    const token = { id: this.#ids.next(), disconnect };
    this.#active.set(laneId, token);
    try {
      previous?.disconnect();
    } catch {
      /* The old callback cannot undo the new fence. */
    }
    const current = () => this.#active.get(laneId) === token;
    return {
      id: token.id,
      current,
      close: () => {
        if (current()) this.#active.delete(laneId);
      },
    };
  }
}
