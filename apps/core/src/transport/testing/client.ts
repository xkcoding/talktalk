import net from "node:net";

import { CoreFrame, CoreToLaneFrame, FrameDecoder, parseFrame } from "@talktalk/protocol";

/** Real Unix test client with event-driven barriers, no sleeps or readiness polling. */
export class UnixClient {
  readonly socket: net.Socket;
  readonly closed: Promise<void>;
  readonly ready: Promise<void>;
  readonly frames: unknown[] = [];
  readonly #decoder = new FrameDecoder(16 * 1024 * 1024);
  readonly #waiters: { count: number; resolve(): void; reject(error: Error): void }[] = [];
  constructor(file: string) {
    this.socket = net.connect(file);
    this.ready = new Promise((resolve, reject) => {
      this.socket.once("connect", resolve);
      this.socket.once("error", reject);
    });
    this.closed = new Promise((resolve) =>
      this.socket.once("close", () => {
        for (const waiter of this.#waiters.splice(0)) waiter.reject(new Error("client_closed"));
        resolve();
      }),
    );
    this.socket.on("data", (data: Buffer) => {
      for (const event of this.#decoder.push(data)) {
        if (event.kind === "error") throw new Error(event.error.code);
        const core = parseFrame(CoreFrame, event.line);
        const lane = parseFrame(CoreToLaneFrame, event.line);
        if (!core.ok && !lane.ok) throw new Error("invalid_server_frame");
        this.frames.push(core.ok ? core.frame : lane.ok ? lane.frame : null);
      }
      for (const waiter of this.#waiters.slice()) {
        if (this.frames.length >= waiter.count) {
          this.#waiters.splice(this.#waiters.indexOf(waiter), 1);
          waiter.resolve();
        }
      }
    });
  }
  send(frame: unknown): void {
    this.socket.write(`${JSON.stringify(frame)}\n`);
  }
  take(count: number): Promise<void> {
    if (this.frames.length >= count) return Promise.resolve();
    return new Promise((resolve, reject) => this.#waiters.push({ count, resolve, reject }));
  }
  close(): void {
    this.socket.destroy();
  }
}
