import type net from "node:net";

import { encodeFrame, type BootId } from "@talktalk/protocol";

import type { Ports } from "../kernel/ports.ts";
import type { Store } from "../store/store.ts";
import type { Authenticator } from "./auth.ts";
import { nativeBindIO } from "./bind-native.ts";
import { BindError, bindEndpoint, type BindAuthority, type Endpoint } from "./bind.ts";
import { Ingress, type IngressHooks, type WireFrame } from "./ingress.ts";
import { nativeListener } from "./listener-native.ts";
import { macPeerAPI } from "./peer-native.ts";
import { inspectPeer } from "./peer.ts";
import type { PresenceSink } from "./presence.ts";
import type { CommandReceipts } from "./receipts.ts";
import type { Projection } from "./snapshot.ts";
import { Subscriptions } from "./subscriptions.ts";

export interface ServerOptions {
  readonly root: string;
  readonly endpoint: Endpoint;
  readonly uid: number;
  readonly authority: BindAuthority;
  readonly auth: Authenticator;
  readonly ports: Ports;
  readonly bootId: BootId;
  readonly coreVersion: string;
  readonly store: Store;
  readonly projection: Projection;
  readonly commands: CommandReceipts;
  readonly safe: IngressHooks["safe"];
  readonly laneWelcome: IngressHooks["laneWelcome"];
  readonly lane: IngressHooks["lane"];
  readonly presence?: PresenceSink;
}

/** Bun's Node socket adapter exposes the descriptor; unsupported runtimes fail closed. */
function descriptor(socket: net.Socket): number | undefined {
  const handle: unknown = Reflect.get(socket, "_handle");
  const fd: unknown = handle && typeof handle === "object" ? Reflect.get(handle, "fd") : undefined;
  return typeof fd === "number" && Number.isSafeInteger(fd) && fd >= 0 ? fd : undefined;
}

/** Actual Unix server. C6 calls this after owning the singleton; C16 supplies domain ports. */
export async function serveEndpoint(options: ServerOptions) {
  const api = macPeerAPI();
  const connections = new Set<Ingress>();
  let stopped = false;
  const accept = (socket: net.Socket) => {
    if (stopped) {
      socket.destroy();
      return;
    }
    const fd = descriptor(socket);
    const peer = fd === undefined ? undefined : inspectPeer(api, fd);
    let blocked = false;
    let ended = false;
    let ingress: Ingress;
    const send = (frame: WireFrame) => {
      if (ended || socket.destroyed) throw new Error("closed_socket");
      const bytes = encodeFrame(frame);
      if (socket.writableLength + Buffer.byteLength(bytes) > 8 * 1024 * 1024) throw new Error("slow_consumer");
      // Node's false means accepted into its queue, not an unwritten frame.
      blocked = !socket.write(bytes);
    };
    const subscriptions = new Subscriptions(
      { store: options.store, projection: options.projection, safe: options.safe },
      {
        offer: (frame) => {
          if (blocked || ended) return false;
          send(frame);
          return true;
        },
        fail: (frame) => {
          ingress.send(frame);
          ingress.close();
        },
      },
    );
    ingress = new Ingress({
      connectionId: options.ports.ids.next(),
      endpoint: options.endpoint,
      peer,
      auth: options.auth,
      ports: options.ports,
      bootId: options.bootId,
      coreVersion: options.coreVersion,
      ...(options.presence ? { presence: options.presence } : {}),
      hooks: {
        safe: options.safe,
        send,
        close: () => {
          ended = true;
          socket.end();
          socket.destroySoon();
        },
        disconnected: () => {
          subscriptions.close();
          connections.delete(ingress);
        },
        command: options.commands.run.bind(options.commands),
        subscribe: (frame) => subscriptions.subscribe(frame.subscriptionId, frame.topics),
        unsubscribe: (id) => subscriptions.unsubscribe(id),
        laneWelcome: options.laneWelcome,
        lane: options.lane,
      },
    });
    connections.add(ingress);
    socket.on("data", (bytes: Buffer) => {
      socket.pause();
      void ingress.receive(bytes).then(
        () => {
          if (!ingress.closed) socket.resume();
          return undefined;
        },
        () => ingress.close(),
      );
    });
    socket.on("drain", () => {
      blocked = false;
      subscriptions.drain();
    });
    socket.on("error", () => ingress.close());
    socket.on("close", () => ingress.close());
  };
  let startupFailure = false;
  try {
    const binding = await bindEndpoint({
      ...options,
      io: nativeBindIO((file) => {
        const listener = nativeListener(file, accept, () => {
          startupFailure = true;
          for (const connection of connections) connection.close();
        });
        return {
          close: () => {
            stopped = true;
            for (const connection of connections) connection.close();
            listener.close();
          },
        };
      }),
    });
    if (startupFailure) {
      binding.close();
      throw new BindError("bind_failed");
    }
    let closed = false;
    return {
      file: binding.file,
      close() {
        if (closed) return;
        closed = true;
        binding.close();
        api.close();
      },
    };
  } catch (error) {
    stopped = true;
    api.close();
    throw error;
  }
}
