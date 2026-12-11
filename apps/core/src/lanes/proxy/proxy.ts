// The per-lane filtering proxy (design D5a, spec "Per-lane filtering proxy"). Seatbelt filters by
// address and port, not hostname, so the lane profile allows exactly one loopback port, this
// proxy's, and the proxy (run by the lane host, outside the sandbox) admits only HTTPS CONNECT to
// the agent kind's model hosts plus the mandate's hosts, chained to the owner's upstream proxy.
// Decisions are logged with host and port only, never payloads or upstream credentials.
import type { Socket } from "bun";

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
  readonly log: (decision: { readonly decision: string; readonly host?: string; readonly port?: string }) => void;
}

export interface LaneProxy {
  readonly port: number;
  stop(): void;
}

const MAX_HEAD = 8 * 1024;
const FORBIDDEN = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const BAD_GATEWAY = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

type Client = { head: Buffer; tunnel?: Socket<Upstream>; established: boolean; pending: Buffer[] };
type Upstream = { client: Socket<Client>; open: boolean; head: Buffer };

/** One exact, lower-case, fully qualified host name: at least two labels, no wildcard, no port. */
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Exact match only: an allow entry never admits its subdomains (spec "Per-lane filtering proxy"). */
function allowedHost(allow: ReadonlySet<string>, host: string): boolean {
  return allow.has(host.toLowerCase());
}

export function startLaneProxy(options: LaneProxyOptions): LaneProxy {
  for (const entry of options.allow)
    if (!HOST_NAME.test(entry)) throw new Error(`lane proxy: invalid allow entry ${JSON.stringify(entry)}`);
  const allow = new Set(options.allow);
  const deny = (socket: Socket<Client>, decision: string, host?: string, port?: string) => {
    options.log({ decision, ...(host === undefined ? {} : { host }), ...(port === undefined ? {} : { port }) });
    socket.end(FORBIDDEN);
  };

  const tunnel = (client: Socket<Client>, host: string, port: string) => {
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
        close: (socket) => void socket.data?.client.end(),
        error: (socket) => void socket.data?.client.end(),
      },
    }).catch(() => {
      options.log({ decision: "upstream_unreachable", host, port });
      client.end(BAD_GATEWAY);
    });
  };

  const established = (client: Socket<Client>, upstream: Socket<Upstream>, early?: Buffer) => {
    client.data.tunnel = upstream;
    client.write("HTTP/1.1 200 Connection established\r\n\r\n");
    if (early !== undefined && early.length > 0) client.write(early);
    for (const buffered of client.data.pending.splice(0)) upstream.write(buffered);
  };

  const listener = Bun.listen<Client>({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    socket: {
      open(socket) {
        socket.data = { head: Buffer.alloc(0), established: false, pending: [] };
      },
      data(socket, chunk) {
        const state = socket.data;
        if (state.established) {
          if (state.tunnel === undefined) state.pending.push(Buffer.from(chunk));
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
        if (port !== "443" || !allowedHost(allow, host)) return deny(socket, "host_not_allowed", host, port);
        options.log({ decision: "allow", host, port });
        state.established = true;
        const rest = state.head.subarray(end + 4);
        if (rest.length > 0) state.pending.push(Buffer.from(rest));
        tunnel(socket, host, port);
      },
      close: (socket) => void socket.data.tunnel?.end(),
      error: (socket) => void socket.data.tunnel?.end(),
    },
  });
  return { port: listener.port, stop: () => listener.stop(true) };
}
