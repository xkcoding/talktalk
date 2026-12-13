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
  readonly #streams = new Map<string, TextRedactionStream | null>();
  #dropping = false;
  get pending(): boolean {
    return this.#dropping || this.#streams.size > 0;
  }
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
    if (this.#dropping || this.#streams.get(key) === null) return [];
    let stream = this.#streams.get(key);
    if (!stream) {
      if (this.#streams.size >= 64) {
        this.cancel();
        this.#dropping = true;
        return [messageGap("streams")];
      }
      stream = this.redact.stream?.() ?? buffered(this.redact);
      this.#streams.set(key, stream);
    }
    try {
      const safe = stream.push(delta);
      if (safe.ok)
        return safe.value ? [{ type: "message.delta", messageId: itemId, itemId, turnId, delta: safe.value }] : [];
    } catch {
      /* A scanner failure drops text; it never exposes a raw fallback. */
    }
    stream.cancel();
    this.#streams.set(key, null);
    return [messageGap("redaction", turnId, itemId)];
  }
  complete(item: unknown, turnId: string): EventBody[] {
    if (!isPlainObject(item) || !wireId(item["id"])) return [];
    const itemId = item["id"],
      key = this.#key(turnId, itemId),
      stream = this.#streams.get(key);
    this.#streams.delete(key);
    if (!stream) return [];
    try {
      const safe = stream.end();
      if (safe.ok)
        return safe.value ? [{ type: "message.delta", messageId: itemId, itemId, turnId, delta: safe.value }] : [];
    } catch {
      /* Keep the gap explicit without stopping otherwise valid work. */
    }
    return [messageGap("redaction", turnId, itemId)];
  }
  cancel(): EventBody[] {
    const lost = this.#streams.size > 0;
    for (const stream of this.#streams.values()) stream?.cancel();
    this.#streams.clear();
    this.#dropping = false;
    return lost ? [messageGap("discarded")] : [];
  }
}

/** C2 has no gap event; a recoverable agent_error carries an explicit nonsecret gap code. */
export function messageGap(reason: string, turnId?: string, itemId?: string): EventBody {
  return {
    type: "session.error",
    code: "agent_error",
    recoverable: true,
    detail: `message_gap_${reason}`,
    ...(turnId === undefined ? {} : { affected: { turnId, ...(itemId === undefined ? {} : { itemId }) } }),
  };
}
