import { scanPatterns } from "./redaction-patterns.ts";
import { MAX_REDACTION_BYTES, REDACTED, Redactor, type SafeResult } from "./redaction.ts";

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
        scanPatterns(this.#buffer).pending,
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
      let cutoff = Math.min(
        scanPatterns(this.#buffer, true).pending,
        this.#redactor.incompleteExactStart(this.#buffer),
      );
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
