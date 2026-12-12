import net from "node:net";

import type { Ports } from "../kernel/ports.ts";
import { BindError } from "./bind.ts";
import type { Peer } from "./peer.ts";

/** Unix streams have no port tuple: pair an unpredictable challenge with kernel UID/PID. */
export class StartupProbe {
  readonly #challenge: Buffer;
  readonly #ports: Ports;
  readonly #uid: number;
  readonly #sockets = new Set<net.Socket>();
  #passed = false;
  constructor(ports: Ports, uid: number) {
    this.#ports = ports;
    this.#uid = uid;
    this.#challenge = Buffer.from(ports.random.bytes(32));
  }

  accept(socket: net.Socket, peer: Peer | undefined): void {
    if (this.#sockets.size >= 32) {
      socket.destroy();
      return;
    }
    this.#sockets.add(socket);
    socket.once("close", () => {
      this.#sockets.delete(socket);
    });
    socket.on("error", () => socket.destroy());
    let bytes = Buffer.alloc(0);
    socket.on("data", (part: Buffer) => {
      if (bytes.length + part.length > this.#challenge.length) {
        socket.destroy();
        return;
      }
      bytes = Buffer.concat([bytes, part]);
      if (bytes.length !== this.#challenge.length) return;
      // Foreign peers never mutate the result, even when inspection failed.
      if (bytes.equals(this.#challenge))
        this.#passed = peer?.uid === this.#uid && peer.pid === process.pid && peer.sandbox === "clear";
      socket.destroy();
    });
  }

  async run(file: string): Promise<void> {
    try {
      await new Promise<void>((resolve, reject) => {
        const client = net.connect(file);
        const fail = () => reject(new BindError("unsupported_peer_check"));
        const cancel = this.#ports.scheduler.after(5000, () => {
          client.destroy();
          fail();
        });
        client.once("connect", () => {
          client.write(this.#challenge);
        });
        client.on("error", () => {
          cancel();
          fail();
        });
        client.once("close", () => {
          cancel();
          if (this.#passed) resolve();
          else fail();
        });
      });
    } finally {
      for (const socket of this.#sockets) socket.destroy();
    }
  }
}
