import { scanPatterns } from "./redaction-patterns.ts";
import { MAX_REDACTION_BYTES, REDACTED, Redactor, type SafeResult, type Span } from "./redaction.ts";

/** Later context can move the boundary into an earlier exact match. Find a fixed point. */
function stableCutoff(cutoff: number, spans: readonly Span[]): number {
  let previous: number;
  do {
    previous = cutoff;
    for (const span of spans)
      if ((span.contextStart ?? span.start) < cutoff && span.end > cutoff) cutoff = span.contextStart ?? span.start;
  } while (cutoff !== previous);
  return cutoff;
}

/** One instance per logical stream, across every delta and stdout/stderr read. */
export class StreamRedactor {
  #parts: string[] = [];
  #units = 0;
  #bytes = 0;
  #scanAt = 1;
  #scannedUnits = 0;
  #decoder = new TextDecoder("utf-8", { fatal: true });
  #redactor: Redactor;
  #closed = false;
  #mode: "bytes" | "text" | undefined;
  #dropping: "line" | "pem" | undefined;
  #dropTail = "";

  constructor(redactor: Redactor) {
    this.#redactor = redactor;
  }

  /** Content-free work counter: used to assert amortized scan bounds without wall-clock tests. */
  get scannedUnits(): number {
    return this.#scannedUnits;
  }

  #reset(text = ""): void {
    this.#parts = text ? [text] : [];
    this.#units = text.length;
    this.#bytes = Buffer.byteLength(text);
    // A stalled candidate is rescanned only after its retained size doubles.
    this.#scanAt = Math.max(1, text.length * 2);
  }

  #scan(eof = false): string {
    const text = this.#parts.join("");
    this.#scannedUnits += text.length;
    if (eof && !text.isWellFormed()) throw new Error("malformed_input");
    let cutoff = Math.min(
      scanPatterns(text, eof).pending,
      eof ? this.#redactor.incompleteExactStart(text) : Math.max(0, text.length - this.#redactor.exactLookbehind),
    );
    cutoff = stableCutoff(cutoff, this.#redactor.spans(text));
    const last = text.charCodeAt(cutoff - 1);
    if (last >= 0xd800 && last <= 0xdbff) cutoff -= 1;
    const prefix = text.slice(0, cutoff);
    if (!prefix.isWellFormed()) throw new Error("malformed_input");
    const safe = this.#redactor.text(prefix) + (eof && cutoff < text.length ? REDACTED : "");
    this.#reset(eof ? "" : text.slice(cutoff));
    return safe;
  }

  #limit(): string {
    const text = this.#parts.join("");
    // Conservatively discard through EOL. PEM content may span lines, so wait for END.
    this.#dropping = text.includes("-----BEGIN ") ? "pem" : "line";
    this.#dropTail = this.#dropping === "pem" ? text.slice(-128) : "";
    this.#reset();
    return REDACTED;
  }

  #discard(text: string): string {
    if (!this.#dropping) return text;
    if (this.#dropping === "line") {
      const end = text.search(/[\r\n]/);
      if (end < 0) return "";
      this.#dropping = undefined;
      return text.slice(end);
    }
    const combined = this.#dropTail + text;
    const end = /-----END (?:[A-Z]+ )?PRIVATE KEY-----/.exec(combined);
    if (!end) {
      this.#dropTail = combined.slice(-128);
      return "";
    }
    // Lookbehind is detection-only: never put discarded bytes back into the scanner.
    // The END may be inside a larger quoted value whose label has been discarded.
    // Resume after its line boundary, not in a now-contextless same-line suffix.
    const consumed = Math.max(0, end.index + end[0].length - this.#dropTail.length);
    this.#dropping = "line";
    this.#dropTail = "";
    return this.#discard(text.slice(consumed));
  }

  #append(text: string): { value: string; limited: boolean } {
    let value = "";
    let limited = false;
    // Bound each scan and temporary append independently of the caller's chunk size.
    for (let offset = 0; offset < text.length; offset += 1024) {
      let part = this.#discard(text.slice(offset, offset + 1024));
      if (!part) continue;
      if (this.#bytes + Buffer.byteLength(part) > MAX_REDACTION_BYTES) {
        value += this.#limit();
        limited = true;
        part = this.#discard(part);
      }
      if (!part) continue;
      const lastPart = this.#parts.at(-1);
      if (lastPart !== undefined && lastPart.length + part.length <= 1024)
        this.#parts[this.#parts.length - 1] = lastPart + part;
      else this.#parts.push(part);
      this.#units += part.length;
      this.#bytes += Buffer.byteLength(part);
      if (this.#units >= this.#scanAt) value += this.#scan();
    }
    return { value, limited };
  }

  push(chunk: Uint8Array | string): SafeResult<string> {
    if (this.#closed) return { ok: false, code: "malformed_input" };
    const mode = typeof chunk === "string" ? "text" : "bytes";
    if (this.#mode && this.#mode !== mode) return this.#fail();
    this.#mode = mode;
    try {
      let value = "";
      let limited = false;
      if (typeof chunk === "string") {
        const appended = this.#append(chunk);
        value = appended.value;
        limited = appended.limited;
      } else {
        for (let offset = 0; offset < chunk.length; offset += 4096) {
          const text = this.#decoder.decode(chunk.subarray(offset, offset + 4096), { stream: true });
          const appended = this.#append(text);
          value += appended.value;
          limited ||= appended.limited;
        }
      }
      return limited ? { ok: true, value, notice: "redaction_limit" } : { ok: true, value };
    } catch {
      return this.#fail();
    }
  }

  end(): SafeResult<string> {
    if (this.#closed) return { ok: false, code: "malformed_input" };
    try {
      if (this.#mode === "bytes") this.#append(this.#decoder.decode());
      const safe = this.#scan(true);
      this.cancel();
      return { ok: true, value: safe };
    } catch {
      return this.#fail();
    }
  }

  /** Cancellation/parser failure discards unresolved content; never flushes it. */
  cancel(): void {
    this.#reset();
    this.#dropping = undefined;
    this.#dropTail = "";
    this.#closed = true;
    this.#decoder = new TextDecoder("utf-8", { fatal: true });
  }
  #fail(): SafeResult<never> {
    this.cancel();
    return { ok: false, code: "malformed_input" };
  }
  toJSON(): never {
    throw new Error("stream_serialization_forbidden");
  }
}
