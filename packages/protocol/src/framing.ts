// Framing (design.md D5, spec "Framing"): newline-delimited JSON, one UTF-8 object per line with a
// string `type`, per-channel size limits. Decoding a line against its channel's schema is the only
// way a frame is used (INV-PROTOCOL-005).
import { errorFrom, type ProtocolError } from "./errors.ts";
import { isPlainObject, redactSecrets, type Schema } from "./schema.ts";

/** Maximum frame size in bytes, excluding the newline. */
export const FRAME_LIMITS = {
  owner: 1024 * 1024,
  tt: 256 * 1024,
  lane: 16 * 1024 * 1024,
} as const;
export type Channel = keyof typeof FRAME_LIMITS;

export type FrameEvent =
  | { readonly kind: "line"; readonly line: string }
  | { readonly kind: "error"; readonly error: ProtocolError };

const NEWLINE = 0x0a;

/**
 * Splits a byte stream into lines. Chunks may split anywhere, including inside a multi-byte UTF-8
 * character. A pending line longer than `maxBytes` yields `frame_too_large` at once and the decoder
 * stops (the rest is never buffered); invalid UTF-8 yields `malformed_frame`. Both are fatal: the
 * receiver sends the error and closes.
 */
export class FrameDecoder {
  readonly #maxBytes: number;
  #pending: Uint8Array[] = [];
  #pendingBytes = 0;
  #failed = false;
  readonly #utf8 = new TextDecoder("utf-8", { fatal: true });

  constructor(maxBytes: number) {
    this.#maxBytes = maxBytes;
  }

  push(chunk: Uint8Array): FrameEvent[] {
    const events: FrameEvent[] = [];
    let start = 0;
    while (!this.#failed && start <= chunk.length) {
      const newline = chunk.indexOf(NEWLINE, start);
      const end = newline === -1 ? chunk.length : newline;
      if (this.#pendingBytes + (end - start) > this.#maxBytes) {
        this.#fail(events, errorFrom("frame_too_large", `frame exceeds ${this.#maxBytes} bytes`));
        break;
      }
      if (end > start) {
        this.#pending.push(chunk.subarray(start, end));
        this.#pendingBytes += end - start;
      }
      if (newline === -1) break;
      const line = this.#takeLine(events);
      if (line !== undefined) events.push({ kind: "line", line });
      start = newline + 1;
    }
    return events;
  }

  #takeLine(events: FrameEvent[]): string | undefined {
    const bytes = new Uint8Array(this.#pendingBytes);
    let offset = 0;
    for (const part of this.#pending) {
      bytes.set(part, offset);
      offset += part.length;
    }
    this.#pending = [];
    this.#pendingBytes = 0;
    try {
      return this.#utf8.decode(bytes);
    } catch {
      this.#fail(events, errorFrom("malformed_frame", "frame is not valid UTF-8"));
      return undefined;
    }
  }

  #fail(events: FrameEvent[], error: ProtocolError): void {
    this.#failed = true;
    this.#pending = [];
    this.#pendingBytes = 0;
    events.push({ kind: "error", error });
  }
}

/** One frame: JSON (which escapes every newline inside strings) plus `\n`. */
export function encodeFrame(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

/** Frame text for logs: every secret-typed value replaced by `[redacted]`. */
export function logFrame<T>(schema: Schema<T>, value: unknown): string {
  return JSON.stringify(redactSecrets(schema.node, value));
}

export type ParsedFrame<T> =
  | { readonly ok: true; readonly frame: T }
  | { readonly ok: false; readonly error: ProtocolError };

/**
 * Parse and decode one line against a channel schema (a union tagged by `type`). Non-JSON, a
 * non-object, a missing `type` or a schema failure give `malformed_frame` (fatal); a `type` the
 * schema does not know gives `unknown_message_type` (non-fatal).
 */
export function parseFrame<T>(schema: Schema<T>, line: string): ParsedFrame<T> {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { ok: false, error: errorFrom("malformed_frame", "frame is not valid JSON") };
  }
  if (!isPlainObject(value)) return { ok: false, error: errorFrom("malformed_frame", "frame is not a JSON object") };
  const type = value["type"];
  if (typeof type !== "string") return { ok: false, error: errorFrom("malformed_frame", "frame has no string type") };
  const node = schema.node;
  if (node.kind === "tagged" && node.tag === "type" && !Object.hasOwn(node.variants, type)) {
    return { ok: false, error: errorFrom("unknown_message_type", `unknown message type ${JSON.stringify(type)}`) };
  }
  const decoded = schema.decode(value);
  if (decoded.ok) return { ok: true, frame: decoded.value };
  const message = `${type}: ${decoded.path === "" ? "frame" : decoded.path} ${decoded.reason}`;
  return { ok: false, error: errorFrom("malformed_frame", message, { details: { path: decoded.path } }) };
}
