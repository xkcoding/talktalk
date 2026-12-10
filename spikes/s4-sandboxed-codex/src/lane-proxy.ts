// Per-lane filtering HTTP CONNECT proxy (runs in the lane host, OUTSIDE the sandbox).
// Seatbelt can filter network by port and "localhost" only, not by hostname, so the lane profile
// allows exactly one loopback port (this proxy) and the proxy enforces the hostname allowlist,
// chaining to the owner's upstream proxy. Every decision is logged (host only, never payloads).
import type { Socket } from "bun";
import { appendFileSync } from "node:fs";
import { UPSTREAM_PROXY } from "./env.ts";

export const CODEX_ALLOW = ["chatgpt.com", "auth.openai.com", "api.openai.com"]; // refined from observation (REPORT §6)

type Client = { buf: Buffer; upstream?: Socket<Up>; established: boolean; pending: Buffer[] };
type Up = { client: Socket<Client>; ok: boolean; buf: Buffer };

export function startLaneProxy(opts: { port: number; allow: string[]; log: string; lane: string }) {
  const allowed = (host: string) => opts.allow.some((a) => host === a || host.endsWith(`.${a}`));
  const log = (o: object) => appendFileSync(opts.log, JSON.stringify({ t: new Date().toISOString(), lane: opts.lane, ...o }) + "\n");
  return Bun.listen<Client>({
    hostname: "127.0.0.1",
    port: opts.port,
    socket: {
      open(s) {
        s.data = { buf: Buffer.alloc(0), established: false, pending: [] };
      },
      data(s, chunk) {
        const st = s.data;
        if (st.established) {
          st.upstream ? st.upstream.write(chunk) : st.pending.push(Buffer.from(chunk));
          return;
        }
        st.buf = Buffer.concat([st.buf, chunk]);
        const end = st.buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const head = st.buf.subarray(0, end).toString("latin1");
        const rest = st.buf.subarray(end + 4);
        const m = /^CONNECT ([^\s:]+):(\d+) HTTP\/1\.[01]/.exec(head);
        if (!m) {
          log({ decision: "deny", reason: "not CONNECT", line: head.split("\r\n")[0]?.slice(0, 80) });
          s.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
          return;
        }
        const [, host, port] = m as unknown as [string, string, string];
        if (!allowed(host) || port !== "443") {
          log({ decision: "deny", host, port });
          s.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
          return;
        }
        log({ decision: "allow", host, port });
        st.established = true;
        if (rest.length) st.pending.push(Buffer.from(rest));
        Bun.connect<Up>({
          hostname: UPSTREAM_PROXY.host,
          port: UPSTREAM_PROXY.port,
          socket: {
            open(u) {
              u.data = { client: s, ok: false, buf: Buffer.alloc(0) };
              u.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`);
            },
            data(u, c) {
              if (u.data.ok) {
                u.data.client.write(c);
                return;
              }
              u.data.buf = Buffer.concat([u.data.buf, c]);
              const e = u.data.buf.indexOf("\r\n\r\n");
              if (e < 0) return;
              const status = u.data.buf.subarray(0, e).toString("latin1").split("\r\n")[0] ?? "";
              if (!/^HTTP\/1\.[01] 200/.test(status)) {
                log({ decision: "upstream-fail", host, status });
                s.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
                u.end();
                return;
              }
              u.data.ok = true;
              st.upstream = u;
              s.write("HTTP/1.1 200 Connection established\r\n\r\n");
              const after = u.data.buf.subarray(e + 4);
              if (after.length) s.write(after);
              for (const p of st.pending) u.write(p);
              st.pending = [];
            },
            close(u) {
              u.data?.client.end();
            },
            error(u) {
              u.data?.client.end();
            },
          },
        }).catch((err) => {
          log({ decision: "upstream-error", host, err: String(err) });
          s.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
        });
      },
      close(s) {
        s.data.upstream?.end();
      },
      error(s) {
        s.data.upstream?.end();
      },
    },
  });
}
