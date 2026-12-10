// Minimal client for `codex app-server` over stdio (newline-delimited JSON, no "jsonrpc" field;
// see spikes/s1-core-runtime/src/codex-client.ts). Untyped on purpose: S4 is about the sandbox,
// not the type pipeline. Every wire message is appended to an evidence log, redacted.
import { appendFileSync } from "node:fs";
import type { Subprocess } from "bun";

export type Msg = { id?: number | string; method?: string; params?: any; result?: any; error?: { code: number; message: string; data?: any } };
export type ServerRequestHandler = (m: Msg) => Promise<unknown>;

const REDACT = [/"(access_token|refresh_token|id_token|accessToken|token)"\s*:\s*"[^"]*"/g];
const redact = (s: string) => REDACT.reduce((acc, r) => acc.replace(r, '"$1":"<redacted>"'), s);

export class Codex {
  proc: Subprocess<"pipe", "pipe", "pipe">;
  private nextId = 1;
  private pending = new Map<number | string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners: ((m: Msg) => void)[] = [];
  readonly exited: Promise<number>;
  stderr = "";

  constructor(
    argv: string[],
    opts: { cwd: string; env: Record<string, string>; log: string; onServerRequest: ServerRequestHandler },
  ) {
    this.proc = Bun.spawn(argv, { cwd: opts.cwd, env: opts.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    this.exited = this.proc.exited;
    const log = (dir: string, line: string) => appendFileSync(opts.log, `${dir} ${redact(line).slice(0, 4000)}\n`);
    this.log = log;
    void (async () => {
      const dec = new TextDecoder();
      let buf = "";
      for await (const chunk of this.proc.stdout) {
        buf += dec.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          log("<", line);
          let m: Msg;
          try {
            m = JSON.parse(line);
          } catch {
            continue;
          }
          if (m.method !== undefined && m.id !== undefined) {
            opts.onServerRequest(m).then(
              (result) => this.write({ id: m.id, result }),
              (err) => this.write({ id: m.id, error: { code: -32603, message: String(err) } }),
            );
          } else if (m.method !== undefined) {
            for (const l of this.listeners) l(m);
          } else if (m.id !== undefined) {
            const p = this.pending.get(m.id);
            if (!p) continue;
            this.pending.delete(m.id);
            m.error ? p.reject(new Error(`codex ${m.error.code}: ${m.error.message}`)) : p.resolve(m.result);
          }
          for (const l of this.listeners) if (m.method !== undefined && m.id !== undefined) l(m);
        }
      }
      for (const p of this.pending.values()) p.reject(new Error("codex app-server closed"));
    })();
    void (async () => {
      const dec = new TextDecoder();
      for await (const c of this.proc.stderr) {
        const s = dec.decode(c);
        this.stderr += s;
        log("!", s.trim());
      }
    })();
  }
  private log: (dir: string, line: string) => void;

  on(l: (m: Msg) => void) {
    this.listeners.push(l);
    return () => (this.listeners = this.listeners.filter((x) => x !== l));
  }

  write(obj: unknown) {
    const line = JSON.stringify(obj);
    this.log(">", line);
    this.proc.stdin.write(line + "\n");
    this.proc.stdin.flush();
  }

  request<R = any>(method: string, params: unknown, timeoutMs = 60_000): Promise<R> {
    const id = this.nextId++;
    return new Promise<R>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout ${method}`)), timeoutMs);
      this.pending.set(id, {
        resolve: (v) => (clearTimeout(t), resolve(v)),
        reject: (e) => (clearTimeout(t), reject(e)),
      });
      this.write({ method, id, params });
    });
  }

  waitFor(pred: (m: Msg) => boolean, timeoutMs: number, what: string): Promise<Msg> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => (off(), reject(new Error(`timeout waiting for ${what}`))), timeoutMs);
      const off = this.on((m) => {
        if (pred(m)) {
          clearTimeout(t);
          off();
          resolve(m);
        }
      });
    });
  }

  async init(name: string, experimentalApi = false) {
    const r = await this.request("initialize", {
      clientInfo: { name, title: "talktalk S4 spike", version: "0.0.0" },
      capabilities: { experimentalApi, requestAttestation: false },
    });
    this.write({ method: "initialized" });
    return r;
  }

  async close() {
    this.proc.stdin.end();
    const t = setTimeout(() => this.proc.kill("SIGTERM"), 3000);
    await this.proc.exited;
    clearTimeout(t);
  }
}
