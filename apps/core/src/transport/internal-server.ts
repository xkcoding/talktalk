import net from "node:net";

import { encodeFrame, type BootId } from "@talktalk/protocol";

import type { Ports } from "../kernel/ports.ts";
import type { Store } from "../store/store.ts";
import type { Authenticator } from "./auth.ts";
import { nativeBindIO } from "./bind-native.ts";
import { BindError, bindEndpoint, type BindAuthority, type Endpoint } from "./bind.ts";
import { Ingress, type IngressHooks, type WireFrame } from "./ingress.ts";
import { nativeListener } from "./listener-native.ts";
import { macPeerAPI } from "./peer-native.ts";
import { inspectPeer, type Peer } from "./peer.ts";
import type { PresenceSink } from "./presence.ts";
import type { CommandReceipts } from "./receipts.ts";
import { RejectionLog } from "./rejections.ts";
import type { Projection } from "./snapshot.ts";
import { Subscriptions } from "./subscriptions.ts";

// Shared by owner and helper listeners; count sockets until the OS close event.
const liveSockets = new Set<net.Socket>();
const CONNECTION_CAP = 128;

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
export function createServer(peerInspection?: (socket: net.Socket) => Peer | undefined) {
  return async function serveEndpoint(options: ServerOptions) {
    let api: ReturnType<typeof macPeerAPI>;
    try {
      api = macPeerAPI();
    } catch {
      throw new BindError("unsupported_peer_check");
    }
    let starting = true;
    let probeSucceeded = false;
    let binding: Awaited<ReturnType<typeof bindEndpoint>> | undefined;
    const connections = new Set<Ingress>();
    const rejections = new RejectionLog();
    let stopped = false;
    const accept = (socket: net.Socket) => {
      if (stopped) {
        socket.destroy();
        return;
      }
      const fd = descriptor(socket);
      let peer: Peer | undefined;
      try {
        peer = peerInspection ? peerInspection(socket) : fd === undefined ? undefined : inspectPeer(api, fd);
      } catch {
        peer = undefined;
      }
      if (starting) {
        probeSucceeded = peer?.uid === options.uid && peer.pid === process.pid && peer.sandbox === "clear";
        socket.destroy();
        return;
      }
      if (!peer || peer.uid !== options.uid || peer.sandbox !== "clear" || liveSockets.size >= CONNECTION_CAP) {
        rejections.record({
          type: "transport.rejected",
          at: options.ports.clock.now(),
          connectionId: options.ports.ids.next(),
          endpoint: options.endpoint,
          code: "unauthorized",
        });
        socket.destroy();
        return;
      }
      liveSockets.add(socket);
      socket.once("close", () => {
        liveSockets.delete(socket);
      });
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
            if (frame.type !== "error" || frame.fatal) ingress.close();
          },
        },
      );
      ingress = new Ingress({
        rejections,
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
      binding = await bindEndpoint({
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
      const endpoint = binding;
      await new Promise<void>((resolve, reject) => {
        const probe = net.connect(endpoint.file);
        const rejectProbe = () => reject(new BindError("unsupported_peer_check"));
        const cancel = options.ports.scheduler.after(5000, () => {
          probe.destroy();
          rejectProbe();
        });
        probe.on("error", () => {
          cancel();
          rejectProbe();
        });
        probe.once("close", () => {
          cancel();
          if (probeSucceeded) resolve();
          else rejectProbe();
        });
      });
      starting = false;
      let closed = false;
      return {
        file: endpoint.file,
        rejections,
        close() {
          if (closed) return;
          closed = true;
          endpoint.close();
          api.close();
        },
      };
    } catch (error) {
      stopped = true;
      binding?.close();
      api.close();
      throw error;
    }
  };
}
