import { MAX_REDACTION_BYTES, REDACTED, Redactor, type SafeResult } from "./redaction.ts";

const PREFIXES = [
  "sk-",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "github_pat_",
  "AKIA",
  "AIza",
  "authorization:",
  "proxy-authorization:",
  "cookie:",
  "set-cookie:",
  "api_key=",
  "api-key=",
  "access_token=",
  "access-token=",
  "refresh_token=",
  "refresh-token=",
  "client_secret=",
  "client-secret=",
  "password=",
  "passwd=",
  "secret=",
  "token=",
  "-----BEGIN ",
];
const CANDIDATES =
  /\b(?:sk-|gh[pousr]_|github_pat_|AKIA|AIza)|\b(?:(?:proxy-)?authorization|(?:set-)?cookie|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|token)\b|-----BEGIN /gi;

/** Earliest incomplete supported pattern; completed candidates can be scanned and emitted. */
function pendingPattern(text: string): number {
  let start = text.length;
  for (const match of text.matchAll(CANDIDATES)) {
    const tail = text.slice(match.index);
    const label = match[0];
    let incomplete = false;
    if (label.startsWith("-----BEGIN")) {
      const header = /^-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/.exec(tail);
      incomplete = header
        ? !/-----END (?:[A-Z]+ )?PRIVATE KEY-----/.test(tail.slice(header[0].length))
        : !tail.includes("\n");
    } else if (/^(?:sk-|gh[pousr]_|github_pat_|AKIA|AIza)$/i.test(label)) {
      incomplete = !/[^A-Za-z0-9_-]/.test(tail.slice(label.length));
    } else {
      const after = tail.slice(label.length);
      const separator = /^\s*[:=]\s*/.exec(after);
      if (!separator) incomplete = /^\s*$/.test(after);
      else if (/authorization|cookie/i.test(label)) incomplete = !/[\r\n]/.test(after.slice(separator[0].length));
      else {
        const value = after.slice(separator[0].length);
        if (value.startsWith('"') || value.startsWith("'")) {
          const quote = value[0];
          let escaped = false;
          let closed = false;
          for (let i = 1; i < value.length; i += 1) {
            const char = value[i];
            if (escaped) escaped = false;
            else if (char === "\\") escaped = true;
            else if (char === quote) {
              closed = true;
              break;
            }
          }
          incomplete = !closed;
        } else incomplete = !/[\s,;}\]]/.test(value);
      }
    }
    if (incomplete) start = Math.min(start, match.index);
  }
  // A prefix can start at the end of any chunk, even in the middle of a header name.
  const lower = text.toLowerCase();
  for (const prefix of PREFIXES) {
    for (let length = Math.min(prefix.length - 1, text.length); length > 0; length -= 1) {
      if (lower.endsWith(prefix.slice(0, length).toLowerCase())) {
        start = Math.min(start, text.length - length);
        break;
      }
    }
  }
  return start;
}

/** One instance per logical stream, across every delta and stdout/stderr read. */
export class StreamRedactor {
  #buffer = "";
  #decoder = new TextDecoder("utf-8", { fatal: true });
  #redactor: Redactor;
  #closed = false;
  #mode: "bytes" | "text" | undefined;

  constructor(redactor: Redactor) {
    this.#redactor = redactor;
  }

  push(chunk: Uint8Array | string): SafeResult<string> {
    if (this.#closed) return { ok: false, code: "malformed_input" };
    const mode = typeof chunk === "string" ? "text" : "bytes";
    if (this.#mode && this.#mode !== mode) return this.#fail("malformed_input");
    this.#mode = mode;
    try {
      if ((typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength) > MAX_REDACTION_BYTES)
        return this.#fail("redaction_limit");
      this.#buffer += typeof chunk === "string" ? chunk : this.#decoder.decode(chunk, { stream: true });
      if (Buffer.byteLength(this.#buffer) > MAX_REDACTION_BYTES) return this.#fail("redaction_limit");
      let cutoff = Math.min(
        pendingPattern(this.#buffer),
        Math.max(0, this.#buffer.length - this.#redactor.exactLookbehind),
      );
      const last = this.#buffer.charCodeAt(cutoff - 1);
      if (last >= 0xd800 && last <= 0xdbff) cutoff -= 1;
      for (const span of this.#redactor.spans(this.#buffer))
        if ((span.contextStart ?? span.start) < cutoff && span.end > cutoff) cutoff = span.contextStart ?? span.start;
      const prefix = this.#buffer.slice(0, cutoff);
      if (!prefix.isWellFormed()) return this.#fail("malformed_input");
      const safe = this.#redactor.text(prefix);
      this.#buffer = this.#buffer.slice(cutoff);
      return { ok: true, value: safe };
    } catch {
      return this.#fail("malformed_input");
    }
  }

  end(): SafeResult<string> {
    if (this.#closed) return { ok: false, code: "malformed_input" };
    try {
      if (this.#mode === "bytes") this.#buffer += this.#decoder.decode();
      // String deltas can split surrogate pairs, but an unpaired one at EOF is malformed.
      if (!this.#buffer.isWellFormed()) return this.#fail("malformed_input");
      let cutoff = Math.min(pendingPattern(this.#buffer), this.#redactor.incompleteExactStart(this.#buffer));
      for (const span of this.#redactor.spans(this.#buffer))
        if ((span.contextStart ?? span.start) < cutoff && span.end > cutoff) cutoff = span.contextStart ?? span.start;
      const safe = this.#redactor.text(this.#buffer.slice(0, cutoff)) + (cutoff < this.#buffer.length ? REDACTED : "");
      this.#buffer = "";
      this.#closed = true;
      return { ok: true, value: safe };
    } catch {
      return this.#fail("malformed_input");
    }
  }

  /** Cancellation/parser failure discards unresolved content; never flushes it. */
  cancel(): void {
    this.#buffer = "";
    this.#closed = true;
    this.#decoder = new TextDecoder("utf-8", { fatal: true });
  }
  #fail(code: "malformed_input" | "redaction_limit"): SafeResult<never> {
    this.cancel();
    return { ok: false, code };
  }
  toJSON(): never {
    throw new Error("stream_serialization_forbidden");
  }
}
