// Frame ports: newline-delimited JSON frames over a Unix socket (protocol framing, D5) or an
// in-memory pair for unit tests. Consumers decode each line with `parseFrame` against their schema.
import { encodeFrame, FrameDecoder } from "@talktalk/protocol";
import type { Socket } from "bun";

export interface FramePort {
  send(frame: object): void;
  close(): void;
  onLine(listener: (line: string) => void): void;
  onClose(listener: () => void): void;
  readonly closed: boolean;
}

class Listeners {
  readonly lines: ((line: string) => void)[] = [];
  readonly closes: (() => void)[] = [];
  closed = false;

  line(text: string): void {
    for (const listener of this.lines) listener(text);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of this.closes.splice(0)) listener();
  }
}

/** The socket side of a frame port; install as the socket's `data` and route its handlers here. */
export class SocketFrames implements FramePort {
  readonly #socket: Socket<SocketFrames>;
  readonly #decoder: FrameDecoder;
  readonly #listeners = new Listeners();
  #pending: Uint8Array = new Uint8Array(0);

  constructor(socket: Socket<SocketFrames>, maxBytes: number) {
    this.#socket = socket;
    this.#decoder = new FrameDecoder(maxBytes);
  }

  get closed(): boolean {
    return this.#listeners.closed;
  }

  send(frame: object): void {
    if (this.closed) return;
    const bytes = new TextEncoder().encode(encodeFrame(frame));
    if (this.#pending.length > 0) {
      this.#pending = concat(this.#pending, bytes);
      return;
    }
    const written = this.#socket.write(bytes);
    if (written < bytes.length) this.#pending = bytes.subarray(Math.max(0, written));
  }

  close(): void {
    if (this.closed) return;
    this.#socket.end();
    this.#listeners.close();
  }

  onLine(listener: (line: string) => void): void {
    this.#listeners.lines.push(listener);
  }

  onClose(listener: () => void): void {
    if (this.closed) listener();
    else this.#listeners.closes.push(listener);
  }

  /** Socket handler: incoming bytes. A framing error closes the connection (fatal per D5). */
  data(chunk: Uint8Array): void {
    for (const event of this.#decoder.push(chunk)) {
      if (this.closed) return;
      if (event.kind === "error") {
        this.close();
        return;
      }
      this.#listeners.line(event.line);
    }
  }

  /** Socket handler: the kernel buffer has room again. */
  drain(): void {
    if (this.#pending.length === 0) return;
    const written = this.#socket.write(this.#pending);
    this.#pending = this.#pending.subarray(Math.max(0, written));
  }

  /** Socket handler: closed or errored. */
  ended(): void {
    this.#listeners.close();
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Socket handlers that route to the `SocketFrames` installed in `open`. */
export function frameHandlers(maxBytes: number, opened: (frames: SocketFrames) => void) {
  return {
    open(socket: Socket<SocketFrames>) {
      socket.data = new SocketFrames(socket, maxBytes);
      opened(socket.data);
    },
    data: (socket: Socket<SocketFrames>, chunk: Uint8Array) => socket.data.data(chunk),
    drain: (socket: Socket<SocketFrames>) => socket.data.drain(),
    /** The peer half-closed (a caller that gave up): treat it as closed. */
    end: (socket: Socket<SocketFrames>) => socket.data.ended(),
    close: (socket: Socket<SocketFrames>) => socket.data.ended(),
    error: (socket: Socket<SocketFrames>) => socket.data.ended(),
  };
}

/** Two connected in-memory ports; delivery is asynchronous (one microtask), like a socket. */
export function framePair(): [FramePort, FramePort] {
  const sides = [new Listeners(), new Listeners()] as const;
  const port = (own: Listeners, peer: Listeners): FramePort => ({
    get closed() {
      return own.closed;
    },
    send(frame) {
      if (own.closed) return;
      const line = JSON.stringify(frame);
      queueMicrotask(() => {
        if (!peer.closed) peer.line(line);
      });
    },
    close() {
      own.close();
      queueMicrotask(() => peer.close());
    },
    onLine: (listener) => own.lines.push(listener),
    onClose: (listener) => (own.closed ? listener() : own.closes.push(listener)),
  });
  return [port(sides[0], sides[1]), port(sides[1], sides[0])];
}
