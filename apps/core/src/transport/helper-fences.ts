import type { IdSource } from "@talktalk/protocol";

export interface HelperConnection {
  /** Core-issued opaque identity, never the client-supplied connEpoch. */
  readonly id: string;
  current(): boolean;
  close(): void;
}

interface OrderedWork {
  run(): Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
}

/** One active connection per authenticated lane, shared by the endpoint authenticator. */
export class HelperConnections {
  readonly #active = new Map<string, { id: string; disconnect(): void }>();
  readonly #ids: IdSource;
  readonly #ordered = new Map<string, OrderedWork[]>();
  constructor(ids: IdSource) {
    this.#ids = ids;
  }
  ordered(laneId: string, run: () => Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => {
      let queue = this.#ordered.get(laneId);
      if (!queue) {
        queue = [];
        this.#ordered.set(laneId, queue);
      }
      queue.push({ run, resolve, reject });
      if (queue.length === 1) void this.#drain(laneId, queue);
    });
  }

  async #drain(laneId: string, queue: OrderedWork[]): Promise<void> {
    while (queue.length) {
      const next = queue[0];
      if (!next) break;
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
