import { isPlainObject } from "@talktalk/protocol";

import { wireId, type EventBody, type Redact } from "./content-events.ts";

/** Structurally supplied by the credentials stream scanner, without a same-batch import. */
export interface TextRedactionStream {
  push(text: string): { ok: true; value: string } | { ok: false; code: string };
  end(): { ok: true; value: string } | { ok: false; code: string };
  cancel(): void;
}
function buffered(redact: Redact): TextRedactionStream {
  let text = "";
  return {
    push(chunk) {
      if (text.length + chunk.length > 1_048_576) {
        text = "";
        return { ok: false, code: "redaction_limit" };
      }
      text += chunk;
      return { ok: true, value: "" };
    },
    end() {
      const value = redact(text);
      text = "";
      return { ok: true, value };
    },
    cancel() {
      text = "";
    },
  };
}
/** Raw held suffixes are memory-only; checkpoints and event journals receive sanitized text only. */
export class MessageRedaction {
  readonly #streams = new Map<string, TextRedactionStream>();
  readonly redact: Redact;
  constructor(redact: Redact) {
    this.redact = redact;
  }
  #key(turnId: string, itemId: string): string {
    return JSON.stringify([turnId, itemId]);
  }
  delta(params: Record<string, unknown>): EventBody[] {
    const turnId = params["turnId"],
      itemId = params["itemId"],
      delta = params["delta"];
    if (!wireId(turnId) || !wireId(itemId) || typeof delta !== "string") throw new Error("message_shape_invalid");
    const key = this.#key(turnId, itemId);
    let stream = this.#streams.get(key);
    if (!stream) {
      if (this.#streams.size >= 64) throw new Error("message_stream_limit");
      stream = this.redact.stream?.() ?? buffered(this.redact);
      this.#streams.set(key, stream);
    }
    const safe = stream.push(delta);
    if (!safe.ok) throw new Error("message_redaction_failed");
    return safe.value ? [{ type: "message.delta", messageId: itemId, itemId, turnId, delta: safe.value }] : [];
  }
  complete(item: unknown, turnId: string): EventBody[] {
    if (!isPlainObject(item) || !wireId(item["id"])) return [];
    const itemId = item["id"],
      key = this.#key(turnId, itemId),
      stream = this.#streams.get(key);
    if (!stream) return [];
    this.#streams.delete(key);
    const safe = stream.end();
    if (!safe.ok) throw new Error("message_redaction_failed");
    return safe.value ? [{ type: "message.delta", messageId: itemId, itemId, turnId, delta: safe.value }] : [];
  }
  cancel(): void {
    for (const stream of this.#streams.values()) stream.cancel();
    this.#streams.clear();
  }
}
