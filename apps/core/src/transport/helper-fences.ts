import type { IdSource } from "@talktalk/protocol";

export interface HelperConnection {
  /** Core-issued opaque identity, never the client-supplied connEpoch. */
  readonly id: string;
  current(): boolean;
  close(): void;
}

/** One active connection per authenticated lane, shared by the endpoint authenticator. */
export class HelperConnections {
  readonly #active = new Map<string, { id: string; disconnect(): void }>();
  readonly #ids: IdSource;
  constructor(ids: IdSource) {
    this.#ids = ids;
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
