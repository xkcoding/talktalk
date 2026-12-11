import { MAX_REDACTION_BYTES, Redactor, type SafeData, type SafeResult } from "./redaction.ts";
import { StreamRedactor } from "./stream-redaction.ts";

export const SINK_FAMILIES = [
  "message",
  "state",
  "audit",
  "receipt",
  "outbox",
  "journal",
  "log",
  "notification",
  "ordinary-wire",
  "tool-result",
  "diff",
  "error",
  "stdout",
  "stderr",
  "artifact",
  "file",
  "argv",
] as const;
export type SinkFamily = (typeof SINK_FAMILIES)[number];
export interface SafeSinkRecord {
  readonly family: SinkFamily;
  readonly value: SafeData;
}
export type SinkWriter = (record: SafeSinkRecord) => void;

/** Consumer-facing conformance boundary. No raw fallback, no exception messages in diagnostics. */
export class SecretSafeSinks {
  #redactor: Redactor;
  #write: SinkWriter;
  #streams = new Map<string, { family: SinkFamily; scanner: StreamRedactor }>();
  constructor(redactor: Redactor, write: SinkWriter) {
    this.#redactor = redactor;
    this.#write = write;
  }

  #emit(family: SinkFamily, safe: SafeResult<SafeData>): SafeResult<void> {
    if (!safe.ok) return safe;
    try {
      this.#write({ family, value: safe.value });
      return safe.notice ? { ok: true, value: undefined, notice: safe.notice } : { ok: true, value: undefined };
    } catch {
      return { ok: false, code: "malformed_input" };
    }
  }
  data(family: SinkFamily, input: unknown): SafeResult<void> {
    return this.#emit(family, this.#redactor.data(input));
  }
  text(family: SinkFamily, input: string): SafeResult<void> {
    // Use data() so scanner failures become refusals instead of raw diagnostics.
    return this.data(family, input);
  }
  frame(family: SinkFamily, bytes: Uint8Array): SafeResult<void> {
    if (bytes.byteLength > MAX_REDACTION_BYTES) return { ok: false, code: "redaction_limit" };
    try {
      const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      return this.data(family, parsed);
    } catch {
      return { ok: false, code: "malformed_input" };
    }
  }
  stream(id: string, family: "stdout" | "stderr" | "message", chunk: Uint8Array | string): SafeResult<void> {
    let entry = this.#streams.get(id);
    if (!entry) {
      if (this.#streams.size >= 64) return { ok: false, code: "redaction_limit" };
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return { ok: false, code: "unsafe_identity" };
      entry = { family, scanner: new StreamRedactor(this.#redactor) };
      this.#streams.set(id, entry);
    }
    if (entry.family !== family) {
      entry.scanner.cancel();
      return { ok: false, code: "unsafe_identity" };
    }
    const safe = entry.scanner.push(chunk);
    if (safe.ok && safe.value === "") return { ok: true, value: undefined };
    return this.#emit(family, safe);
  }
  end(id: string): SafeResult<void> {
    const entry = this.#streams.get(id);
    if (!entry) return { ok: false, code: "malformed_input" };
    const safe = entry.scanner.end();
    this.#streams.delete(id);
    if (safe.ok && safe.value === "") return { ok: true, value: undefined };
    return this.#emit(entry.family, safe);
  }
  cancel(id: string): void {
    this.#streams.get(id)?.scanner.cancel();
    this.#streams.delete(id);
  }
  dispose(): void {
    for (const entry of this.#streams.values()) entry.scanner.cancel();
    this.#streams.clear();
  }
}
