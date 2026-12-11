// The per-lane filtering proxy (design D5a, spec "Per-lane filtering proxy"). Seatbelt filters by
// address and port, not hostname, so the lane profile allows exactly one loopback port, this
// proxy's, and the proxy (run by the lane host, outside the sandbox) admits only HTTPS CONNECT to
// the agent kind's model hosts plus the mandate's hosts, chained to the owner's upstream proxy.
// Decisions are logged with host and port only, never payloads or upstream credentials. Host
// resources are bounded: at most 128 client connections, a CONNECT head and an upstream reply head
// of 8 KiB each, 256 KiB buffered before a tunnel exists, a 10 s deadline for the handshake, and
// at most 128 upstream sockets; an upstream socket is tracked from the moment it is dialled and is
// closed with its client (hang-up, deadline, buffer limit), established or not.
import { timingSafeEqual } from "node:crypto";

import type { Cancel } from "@talktalk/protocol";
import type { Socket } from "bun";

import { systemPorts, type Scheduler } from "../../kernel/ports.ts";

/** Codex's model hosts (S4 criterion 10), matched exactly: no subdomain of either is allowed. */
export const CODEX_HOSTS = ["chatgpt.com", "auth.openai.com"] as const;

export interface UpstreamProxy {
  readonly host: string;
  readonly port: number;
  /** Value of `Proxy-Authorization` for the upstream (memory only, never logged). */
  readonly authorization?: string;
}

export interface LaneProxyOptions {
  /** Exact lower-case host names (no wildcard form exists); port 443 only. */
  readonly allow: readonly string[];
  /** The owner's upstream proxy; without one the proxy connects to the host directly. */
  readonly upstream?: UpstreamProxy;
  /** Loopback port; 0 picks a free one. */
  readonly port?: number;
  /** Runs the handshake deadline (default: the system scheduler). */
  readonly scheduler?: Scheduler;
  /**
   * This attempt's proxy credential: every CONNECT must carry `Proxy-Authorization: Basic
   * base64("lane:<credential>")` (the agent's proxy URL holds it) or is refused 407. A process that
   * outlived its attempt (design D9) cannot use a later lane's proxy on the same port.
   */
  readonly credential?: string;
  readonly log: (decision: { readonly decision: string; readonly host?: string; readonly port?: string }) => void;
}

export interface LaneProxy {
  readonly port: number;
  stop(): void;
}

const MAX_HEAD = 8 * 1024;
/** Bytes a client may send after its CONNECT and before the tunnel exists. */
const MAX_PENDING_BYTES = 256 * 1024;
/** From accepting a client to an established tunnel. */
const HANDSHAKE_MS = 10_000;
const MAX_CONNECTIONS = 128;
const FORBIDDEN = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const BAD_GATEWAY = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const PROXY_AUTH_REQUIRED =
  'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="talktalk-lane"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n';
const GATEWAY_TIMEOUT = "HTTP/1.1 504 Gateway Timeout\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

type Client = {
  head: Buffer;
  /** The upstream socket from the moment it opened (before the CONNECT handshake completes). */
  upstream?: Socket<Upstream>;
  tunnel?: Socket<Upstream>;
  /** The CONNECT was admitted; data now waits for (or flows through) the tunnel. */
  admitted: boolean;
  target?: { readonly host: string; readonly port: string };
  pending: Buffer[];
  pendingBytes: number;
  deadline: Cancel;
  closed: boolean;
};
type Upstream = { client: Socket<Client>; open: boolean; head: Buffer };

/** One exact, lower-case, fully qualified host name: at least two labels, no wildcard, no port. */
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** True when the CONNECT head carries this attempt's credential (compared in constant time). */
function authorized(head: string, expected: Buffer): boolean {
  const line = head.split("\r\n").find((entry) => /^proxy-authorization:/i.test(entry));
  const given = Buffer.from(line === undefined ? "" : line.slice(line.indexOf(":") + 1).trim());
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Exact match only: an allow entry never admits its subdomains (spec "Per-lane filtering proxy"). */
function allowedHost(allow: ReadonlySet<string>, host: string): boolean {
  return allow.has(host.toLowerCase());
}

export function startLaneProxy(options: LaneProxyOptions): LaneProxy {
  for (const entry of options.allow)
    if (!HOST_NAME.test(entry)) throw new Error(`lane proxy: invalid allow entry ${JSON.stringify(entry)}`);
  const allow = new Set(options.allow);
  const scheduler = options.scheduler ?? systemPorts().scheduler;
  const expected =
    options.credential === undefined
      ? undefined
      : Buffer.from(`Basic ${Buffer.from(`lane:${options.credential}`).toString("base64")}`);
  let connections = 0;
  /** Upstream sockets dialled and not yet closed (including connects still in flight). */
  let upstreams = 0;
  const deny = (socket: Socket<Client>, decision: string, host?: string, port?: string) => {
    options.log({ decision, ...(host === undefined ? {} : { host }), ...(port === undefined ? {} : { port }) });
    socket.end(FORBIDDEN);
  };

  const tunnel = (client: Socket<Client>, host: string, port: string) => {
    if (upstreams >= MAX_CONNECTIONS) {
      options.log({ decision: "too_many_upstreams", host, port });
      client.end(BAD_GATEWAY);
      return;
    }
    upstreams += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      upstreams -= 1;
    };
    const upstream = options.upstream;
    const target =
      upstream === undefined
        ? { hostname: host, port: Number(port) }
        : { hostname: upstream.host, port: upstream.port };
    Bun.connect<Upstream>({
      ...target,
      socket: {
        open(socket) {
          socket.data = {
            client,
            open: upstream === undefined,
            head: Buffer.alloc(0),
          };
          client.data.upstream = socket;
          if (client.data.closed) return void socket.end();
          if (upstream === undefined) return established(client, socket);
          const auth = upstream.authorization === undefined ? "" : `Proxy-Authorization: ${upstream.authorization}\r\n`;
          socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}\r\n`);
        },
        data(socket, chunk) {
          if (socket.data.open) {
            socket.data.client.write(chunk);
            return;
          }
          socket.data.head = Buffer.concat([socket.data.head, chunk]);
          const end = socket.data.head.indexOf("\r\n\r\n");
          if (end < 0 && socket.data.head.length > MAX_HEAD) {
            options.log({ decision: "upstream_head_too_large", host, port });
            client.end(BAD_GATEWAY);
            socket.end();
            return;
          }
          if (end < 0) return;
          const status = socket.data.head.subarray(0, end).toString("latin1").split("\r\n")[0] ?? "";
          if (!/^HTTP\/1\.[01] 200/.test(status)) {
            options.log({ decision: "upstream_refused", host, port });
            client.end(BAD_GATEWAY);
            socket.end();
            return;
          }
          socket.data.open = true;
          established(client, socket, socket.data.head.subarray(end + 4));
        },
        close: (socket) => (release(), void socket.data?.client.end()),
        error: (socket) => (release(), void socket.data?.client.end()),
      },
    }).catch(() => {
      release();
      options.log({ decision: "upstream_unreachable", host, port });
      client.end(BAD_GATEWAY);
    });
  };

  const established = (client: Socket<Client>, upstream: Socket<Upstream>, early?: Buffer) => {
    client.data.deadline();
    client.data.tunnel = upstream;
    client.write("HTTP/1.1 200 Connection established\r\n\r\n");
    if (early !== undefined && early.length > 0) client.write(early);
    for (const buffered of client.data.pending.splice(0)) upstream.write(buffered);
    client.data.pendingBytes = 0;
  };

  /** Buffers data until the tunnel exists; past MAX_PENDING_BYTES the client is closed. */
  const buffer = (socket: Socket<Client>, chunk: Uint8Array) => {
    const state = socket.data;
    state.pendingBytes += chunk.length;
    if (state.pendingBytes > MAX_PENDING_BYTES) {
      options.log({ decision: "buffer_limit", ...state.target });
      state.pending = [];
      socket.end();
      state.upstream?.end();
      return;
    }
    state.pending.push(Buffer.from(chunk));
  };

  const closed = (socket: Socket<Client>) => {
    if (socket.data.closed) return;
    socket.data.closed = true;
    connections -= 1;
    socket.data.deadline();
    socket.data.upstream?.end();
  };

  const listener = Bun.listen<Client>({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    socket: {
      open(socket) {
        connections += 1;
        const deadline = scheduler.after(HANDSHAKE_MS, () => {
          if (socket.data.tunnel !== undefined || socket.data.closed) return;
          options.log({ decision: "handshake_timeout", ...socket.data.target });
          socket.end(socket.data.admitted ? GATEWAY_TIMEOUT : FORBIDDEN);
          socket.data.upstream?.end();
        });
        socket.data = { head: Buffer.alloc(0), admitted: false, pending: [], pendingBytes: 0, deadline, closed: false };
        if (connections > MAX_CONNECTIONS) {
          options.log({ decision: "too_many_connections" });
          socket.end();
        }
      },
      data(socket, chunk) {
        const state = socket.data;
        if (state.closed) return;
        if (state.admitted) {
          if (state.tunnel === undefined) buffer(socket, chunk);
          else state.tunnel.write(chunk);
          return;
        }
        state.head = Buffer.concat([state.head, chunk]);
        const end = state.head.indexOf("\r\n\r\n");
        if (end < 0) {
          if (state.head.length > MAX_HEAD) deny(socket, "head_too_large");
          return;
        }
        const line = state.head.subarray(0, end).toString("latin1").split("\r\n")[0] ?? "";
        const match = /^CONNECT ([A-Za-z0-9.-]+):(\d{1,5}) HTTP\/1\.[01]$/.exec(line);
        if (match === null) return deny(socket, "not_connect");
        const [, host = "", port = ""] = match;
        if (expected !== undefined && !authorized(state.head.subarray(0, end).toString("latin1"), expected)) {
          options.log({ decision: "credential_refused", host, port });
          return void socket.end(PROXY_AUTH_REQUIRED);
        }
        if (port !== "443" || !allowedHost(allow, host)) return deny(socket, "host_not_allowed", host, port);
        options.log({ decision: "allow", host, port });
        state.admitted = true;
        state.target = { host, port };
        const rest = state.head.subarray(end + 4);
        state.head = Buffer.alloc(0);
        if (rest.length > 0) buffer(socket, rest);
        if (!state.closed) tunnel(socket, host, port);
      },
      close: closed,
      error: closed,
    },
  });
  return { port: listener.port, stop: () => listener.stop(true) };
}
