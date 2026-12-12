// The per-lane filtering proxy (task 4.4) against loopback stand-in upstreams.
import { describe, expect, test } from "bun:test";

import { fakePorts } from "../../kernel/fakes.ts";
import { CODEX_HOSTS, startLaneProxy, type UpstreamProxy } from "./proxy.ts";

/** A stand-in upstream proxy: answers CONNECT with 200 (or `status`), then echoes the tunnel. */
function standInUpstream(status = "200 Connection established") {
  const heads: string[] = [];
  const server = Bun.listen<{ head: string; open: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = { head: "", open: false };
      },
      data(socket, chunk) {
        if (socket.data.open) {
          socket.write(chunk);
          return;
        }
        socket.data.head += Buffer.from(chunk).toString("latin1");
        if (!socket.data.head.includes("\r\n\r\n")) return;
        heads.push(socket.data.head);
        socket.data.open = true;
        socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
      },
    },
  });
  return { port: server.port, heads, stop: () => server.stop(true) };
}

/** Opens a CONNECT through the proxy; resolves with the status line and, if 200, the echo of "ping". */
function connectThrough(proxyPort: number, request: string): Promise<{ status: string; echo: string }> {
  return new Promise((resolve) => {
    let text = "";
    let sentPing = false;
    void Bun.connect({
      hostname: "127.0.0.1",
      port: proxyPort,
      socket: {
        open: (socket) => void socket.write(request),
        data(socket, chunk) {
          text += Buffer.from(chunk).toString("latin1");
          const end = text.indexOf("\r\n\r\n");
          if (end < 0) return;
          const status = text.slice(0, text.indexOf("\r\n"));
          if (!status.includes(" 200 ")) return resolve({ status, echo: "" });
          if (!sentPing) {
            sentPing = true;
            socket.write("ping");
          }
          const body = text.slice(end + 4);
          if (body.length >= 4) {
            resolve({ status, echo: body }); // before end(): end() runs the close handler synchronously
            socket.end();
          }
        },
        close: () => resolve({ status: text.slice(0, text.indexOf("\r\n")), echo: "" }),
      },
    });
  });
}

const connect = (host: string, port = 443) => `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`;

function proxyWith(allow: readonly string[], upstream: UpstreamProxy) {
  const log: string[] = [];
  const proxy = startLaneProxy({ allow, upstream, log: (entry) => log.push(JSON.stringify(entry)) });
  return { proxy, log };
}

describe("lane proxy", () => {
  test("an allowlisted model host is tunnelled through the upstream proxy", async () => {
    const upstream = standInUpstream();
    const { proxy, log } = proxyWith(CODEX_HOSTS, { host: "127.0.0.1", port: upstream.port });
    expect(await connectThrough(proxy.port, connect("chatgpt.com"))).toEqual({
      status: "HTTP/1.1 200 Connection established",
      echo: "ping",
    });
    expect(upstream.heads.map((head) => head.split("\r\n")[0])).toEqual(["CONNECT chatgpt.com:443 HTTP/1.1"]);
    expect(log).toEqual([JSON.stringify({ decision: "allow", host: "chatgpt.com", port: "443" })]);
    proxy.stop();
    upstream.stop();
  });

  test.each([
    ["a host outside the allowlist", connect("example.com")],
    ["an allowlisted host on another port", connect("chatgpt.com", 80)],
    ["a plain HTTP request", "GET http://chatgpt.com/ HTTP/1.1\r\nHost: chatgpt.com\r\n\r\n"],
    ["a look-alike host", connect("chatgpt.com.evil.example")],
    ["a subdomain of an allowlisted model host", connect("attacker.chatgpt.com")],
    ["a subdomain of the other model host", connect("x.auth.openai.com")],
    ["an allowlisted host with a trailing dot", connect("chatgpt.com.")],
  ])("%s is refused and never reaches the upstream", async (_name, request) => {
    const upstream = standInUpstream();
    const { proxy } = proxyWith(CODEX_HOSTS, { host: "127.0.0.1", port: upstream.port });
    expect((await connectThrough(proxy.port, request)).status).toBe("HTTP/1.1 403 Forbidden");
    expect(upstream.heads).toEqual([]);
    proxy.stop();
    upstream.stop();
  });

  test("a mandate host is allowed in addition to the model hosts, every other host refused", async () => {
    const upstream = standInUpstream();
    const { proxy } = proxyWith([...CODEX_HOSTS, "registry.npmjs.org"], { host: "127.0.0.1", port: upstream.port });
    expect((await connectThrough(proxy.port, connect("registry.npmjs.org"))).status).toContain(" 200 ");
    expect((await connectThrough(proxy.port, connect("auth.openai.com"))).status).toContain(" 200 ");
    expect((await connectThrough(proxy.port, connect("pypi.org"))).status).toBe("HTTP/1.1 403 Forbidden");
    proxy.stop();
    upstream.stop();
  });

  test("a mandate host is matched exactly: its subdomains are refused and never reach the upstream", async () => {
    const upstream = standInUpstream();
    const { proxy } = proxyWith([...CODEX_HOSTS, "packages.example.com"], { host: "127.0.0.1", port: upstream.port });
    const request = connect("attacker.packages.example.com");
    expect((await connectThrough(proxy.port, request)).status).toBe("HTTP/1.1 403 Forbidden");
    expect(upstream.heads).toEqual([]);
    proxy.stop();
    upstream.stop();
  });

  test.each([["*.example.com"], [".example.com"], ["Example.COM"], [""], ["example.com:443"], ["localhost"]])(
    "an allow entry that is not one exact lower-case host name (%p) stops the proxy from starting",
    (entry) => {
      expect(() => startLaneProxy({ allow: [...CODEX_HOSTS, entry], log: () => undefined })).toThrow(
        "lane proxy: invalid allow entry",
      );
    },
  );

  test("upstream credentials reach the upstream but are never logged", async () => {
    const upstream = standInUpstream();
    const credential = `Basic ${Buffer.from(["owner", crypto.randomUUID()].join(":")).toString("base64")}`;
    const { proxy, log } = proxyWith(CODEX_HOSTS, {
      host: "127.0.0.1",
      port: upstream.port,
      authorization: credential,
    });
    await connectThrough(proxy.port, connect("chatgpt.com"));
    expect(upstream.heads[0]).toContain(`Proxy-Authorization: ${credential}\r\n`);
    expect(log.join("\n")).not.toContain(credential);
    proxy.stop();
    upstream.stop();
  });

  test("an upstream that refuses the tunnel yields 502 to the lane", async () => {
    const upstream = standInUpstream("407 Proxy Authentication Required");
    const { proxy, log } = proxyWith(CODEX_HOSTS, { host: "127.0.0.1", port: upstream.port });
    expect((await connectThrough(proxy.port, connect("chatgpt.com"))).status).toBe("HTTP/1.1 502 Bad Gateway");
    expect(log.at(-1)).toBe(JSON.stringify({ decision: "upstream_refused", host: "chatgpt.com", port: "443" }));
    proxy.stop();
    upstream.stop();
  });
});

/** An upstream proxy that accepts connections and never answers (a stalled CONNECT handshake). */
function stalledUpstream() {
  const opened: { resolve?: () => void } = {};
  const shut: { resolve?: () => void } = {};
  const connected = new Promise<void>((resolve) => (opened.resolve = resolve));
  /** Resolves when the proxy closes its upstream connection (never by this fixture's teardown). */
  const closed = new Promise<void>((resolve) => (shut.resolve = resolve));
  let received = 0;
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: () => opened.resolve?.(),
      data: (_socket, chunk) => void (received += chunk.length),
      close: () => shut.resolve?.(),
    },
  });
  return { port: server.port, connected, closed, received: () => received, stop: () => server.stop(true) };
}

/** Opens a CONNECT and resolves with everything the proxy sent before it closed the connection. */
function untilClosed(proxyPort: number, request: string, flood?: Uint8Array) {
  return new Promise<string>((resolve) => {
    let text = "";
    void Bun.connect({
      hostname: "127.0.0.1",
      port: proxyPort,
      socket: {
        open(socket) {
          socket.write(request);
          if (flood !== undefined) socket.write(flood);
        },
        // A partial write drains later: keep pouring until the proxy closes the connection.
        drain(socket) {
          if (flood !== undefined) socket.write(flood);
        },
        data: (_socket, chunk) => void (text += Buffer.from(chunk).toString("latin1")),
        close: () => resolve(text),
        error: () => resolve(text),
      },
    });
  });
}

describe("lane proxy bounds on the unsandboxed lane host", () => {
  test("data sent before the tunnel is established is capped: past the cap the client is closed", async () => {
    const upstream = stalledUpstream();
    const { proxy, log } = proxyWith(CODEX_HOSTS, { host: "127.0.0.1", port: upstream.port });
    const closed = untilClosed(proxy.port, connect("chatgpt.com"), new Uint8Array(1024 * 1024));
    expect(await closed).toBe("");
    expect(log.at(-1)).toBe(JSON.stringify({ decision: "buffer_limit", host: "chatgpt.com", port: "443" }));
    proxy.stop();
    upstream.stop();
  }, 3_000);

  test("a CONNECT handshake that does not complete within the deadline is answered 504", async () => {
    const upstream = stalledUpstream();
    const ports = fakePorts();
    const log: string[] = [];
    const proxy = startLaneProxy({
      allow: CODEX_HOSTS,
      upstream: { host: "127.0.0.1", port: upstream.port },
      scheduler: ports.scheduler,
      log: (entry) => log.push(JSON.stringify(entry)),
    });
    const closed = untilClosed(proxy.port, connect("chatgpt.com"));
    await upstream.connected;
    ports.time.advanceToNext();
    expect((await closed).split("\r\n")[0]).toBe("HTTP/1.1 504 Gateway Timeout");
    expect(log.at(-1)).toBe(JSON.stringify({ decision: "handshake_timeout", host: "chatgpt.com", port: "443" }));
    proxy.stop();
    upstream.stop();
  }, 3_000);
});

describe("lane proxy releases every upstream socket with its client", () => {
  test("a handshake deadline closes the stalled upstream connection, not only the client", async () => {
    const upstream = stalledUpstream();
    const ports = fakePorts();
    const proxy = startLaneProxy({
      allow: CODEX_HOSTS,
      upstream: { host: "127.0.0.1", port: upstream.port },
      scheduler: ports.scheduler,
      log: () => undefined,
    });
    const client = untilClosed(proxy.port, connect("chatgpt.com"));
    await upstream.connected;
    ports.time.advanceToNext();
    await client;
    await upstream.closed; // before any teardown: a leaked upstream would hang here
    proxy.stop();
    upstream.stop();
  }, 3_000);

  test("a client that hangs up during the handshake closes the upstream connection", async () => {
    const upstream = stalledUpstream();
    const { proxy } = proxyWith(CODEX_HOSTS, { host: "127.0.0.1", port: upstream.port });
    const socket = await new Promise<{ end(): void }>((resolve) => {
      void Bun.connect({
        hostname: "127.0.0.1",
        port: proxy.port,
        socket: { open: (opened) => (opened.write(connect("chatgpt.com")), resolve(opened)), data: () => undefined },
      });
    });
    await upstream.connected;
    socket.end();
    await upstream.closed;
    proxy.stop();
    upstream.stop();
  }, 3_000);

  test("at most 128 clients are open at once; the next is closed without a reply", async () => {
    const upstream = stalledUpstream();
    const { proxy, log } = proxyWith(CODEX_HOSTS, { host: "127.0.0.1", port: upstream.port });
    const open: { end(): void }[] = [];
    for (let n = 0; n < 128; n += 1)
      open.push(
        await new Promise<{ end(): void }>((resolve) => {
          void Bun.connect({
            hostname: "127.0.0.1",
            port: proxy.port,
            socket: { open: resolve, data: () => undefined },
          });
        }),
      );
    expect(await untilClosed(proxy.port, connect("chatgpt.com"))).toBe("");
    expect(log.at(-1)).toBe(JSON.stringify({ decision: "too_many_connections" }));
    for (const socket of open) socket.end();
    proxy.stop();
    upstream.stop();
  }, 5_000);
});

const basic = (secret: string) => `Basic ${Buffer.from(`lane:${secret}`).toString("base64")}`;
const withAuth = (value: string) =>
  `CONNECT chatgpt.com:443 HTTP/1.1\r\nHost: chatgpt.com:443\r\nProxy-Authorization: ${value}\r\n\r\n`;

describe("the lane proxy serves only its own attempt (a survivor cannot use a later lane's proxy)", () => {
  const credential = ["fake", "proxy", crypto.randomUUID()].join("-");

  test.each([
    ["no credential", connect("chatgpt.com")],
    ["another attempt's credential", withAuth(basic("another-attempt"))],
  ])("a CONNECT with %s is refused 407 and never reaches the upstream", async (_name, request) => {
    const upstream = standInUpstream();
    const log: string[] = [];
    const proxy = startLaneProxy({
      allow: CODEX_HOSTS,
      upstream: { host: "127.0.0.1", port: upstream.port },
      credential,
      log: (entry) => log.push(JSON.stringify(entry)),
    });
    expect((await connectThrough(proxy.port, request)).status).toBe("HTTP/1.1 407 Proxy Authentication Required");
    expect(upstream.heads).toEqual([]);
    expect(log.join("\n")).not.toContain(credential);
    proxy.stop();
    upstream.stop();
  });

  test("a CONNECT with this attempt's credential is tunnelled, and the credential is not passed upstream", async () => {
    const upstream = standInUpstream();
    const proxy = startLaneProxy({
      allow: CODEX_HOSTS,
      upstream: { host: "127.0.0.1", port: upstream.port },
      credential,
      log: () => undefined,
    });
    expect((await connectThrough(proxy.port, withAuth(basic(credential)))).status).toBe(
      "HTTP/1.1 200 Connection established",
    );
    expect(upstream.heads.join("")).not.toContain(basic(credential));
    proxy.stop();
    upstream.stop();
  });
});
