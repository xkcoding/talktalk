import { SecretValue } from "./secret-value.ts";

export const REDACTION_VERSION = "credentials-v1";
export const REDACTED = "[redacted]";
export const MAX_REDACTION_BYTES = 1_048_576;
export interface Span {
  readonly start: number;
  readonly end: number;
  readonly contextStart?: number;
}
export type SafeResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: "unsafe_identity" | "malformed_input" | "redaction_limit";
    };
export type SafeData = null | boolean | number | string | SafeData[] | { [key: string]: SafeData };
const IDENTITIES = new Set([
  "id",
  "type",
  "entity",
  "name",
  "taskId",
  "attemptId",
  "laneId",
  "credentialId",
  "requestKey",
  "commandId",
  "templateId",
  "mandateId",
  "subscriptionId",
  "topic",
]);
const SENSITIVE_KEY =
  /^(?:password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|authorization|proxy-authorization|cookie|set-cookie)$/i;

function coveredByMarker(text: string, span: Span): boolean {
  const at = text.lastIndexOf(REDACTED, span.start);
  return at >= 0 && span.start >= at && span.end <= at + REDACTED.length;
}
function matches(text: string, pattern: RegExp, group = 0): Span[] {
  const spans: Span[] = [];
  for (const match of text.matchAll(pattern)) {
    const value = match[group];
    if (!value) continue;
    const start = match.index + (group === 0 ? 0 : match[0].lastIndexOf(value));
    spans.push({ start, end: start + value.length, contextStart: match.index });
  }
  return spans;
}

/** These are declared formats, not a universal detector for arbitrary/encoded secrets. */
export function patternSpans(text: string): Span[] {
  return [
    ...matches(
      text,
      /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{20,})/g,
    ),
    ...matches(text, /\b(?:proxy-)?authorization\s*:\s*(?:bearer|basic)\s+([^\r\n,;]+)/gi, 1),
    ...matches(text, /\b(?:set-cookie|cookie)\s*:\s*([^\r\n]+)/gi, 1),
    ...matches(text, /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )?PRIVATE KEY-----|$)/g),
    ...matches(
      text,
      /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|token)\s*[:=]\s*("(?:\\.|[^"\\])*"|'[^']*'|[^\s,;}\]]+)/gi,
      1,
    ),
  ];
}

/** Only range metadata escapes scanning; no matched value is included in diagnostics. */
export class Redactor {
  #exact = new Map<number, string>();
  #sequence = 0;

  register(value: SecretValue): () => void {
    const text = value.use((bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (text.length === 0) throw new Error("empty_exact_value");
    const id = ++this.#sequence;
    this.#exact.set(id, text);
    return () => {
      this.#exact.delete(id);
    };
  }

  /** Maximum retained lookbehind in UTF-16 units, including every still-active rotation. */
  get exactLookbehind(): number {
    let longest = 0;
    for (const value of this.#exact.values()) longest = Math.max(longest, value.length);
    return Math.max(0, longest - 1);
  }

  /** Withhold an exact-value prefix on incomplete EOF rather than flushing it raw. */
  incompleteExactStart(text: string): number {
    let start = text.length;
    for (const value of this.#exact.values()) {
      for (let length = Math.min(value.length - 1, text.length); length > 0; length -= 1) {
        if (text.endsWith(value.slice(0, length))) {
          start = Math.min(start, text.length - length);
          break;
        }
      }
    }
    return start;
  }

  spans(text: string): Span[] {
    const spans = patternSpans(text);
    for (const value of this.#exact.values()) {
      let from = 0;
      for (;;) {
        const at = text.indexOf(value, from);
        if (at === -1) break;
        spans.push({ start: at, end: at + value.length });
        from = at + 1; // Overlaps must be masked too.
      }
    }
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged: { start: number; end: number; contextStart?: number }[] = [];
    for (const span of spans) {
      if (coveredByMarker(text, span)) continue;
      const prior = merged.at(-1);
      if (prior && span.start <= prior.end) {
        prior.end = Math.max(prior.end, span.end);
        prior.contextStart = Math.min(prior.contextStart ?? prior.start, span.contextStart ?? span.start);
      } else merged.push({ ...span });
    }
    return merged;
  }

  text(text: string): string {
    if (Buffer.byteLength(text) > MAX_REDACTION_BYTES) throw new Error("redaction_limit");
    let output = "";
    let end = 0;
    for (const span of this.spans(text)) {
      output += text.slice(end, span.start) + REDACTED;
      end = span.end;
    }
    return output + text.slice(end);
  }

  /** Parsed plain JSON only. Getter/prototype/cycle/size failures never fall back to raw serialization. */
  data(input: unknown, identities: ReadonlySet<string> = IDENTITIES): SafeResult<SafeData> {
    const visited = new Set<object>();
    let remaining = MAX_REDACTION_BYTES;
    const scanString = (text: string) => {
      remaining -= Buffer.byteLength(text);
      if (remaining < 0) throw new Error("redaction_limit");
      return this.text(text);
    };
    const walk = (value: unknown, depth: number): SafeData => {
      remaining -= 1;
      if (remaining < 0 || depth > 64) throw new Error("redaction_limit");
      if (typeof value === "string") return scanString(value);
      if (value === null || typeof value === "boolean") return value;
      if (typeof value === "number" && Number.isFinite(value)) return value;
      if (typeof value !== "object" || value === null || visited.has(value)) throw new Error("malformed_input");
      visited.add(value);
      try {
        if (Array.isArray(value)) return value.map((entry: unknown) => walk(entry, depth + 1));
        if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
          throw new Error("malformed_input");
        const result: { [key: string]: SafeData } = Object.create(null);
        for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
          if (!descriptor.enumerable) continue;
          if (!("value" in descriptor)) throw new Error("malformed_input");
          const safeKey = scanString(key);
          const safeValue = SENSITIVE_KEY.test(key) ? REDACTED : walk(descriptor.value, depth + 1);
          if (identities.has(key) && (safeKey !== key || safeValue !== descriptor.value))
            throw new Error("unsafe_identity");
          if (Object.hasOwn(result, safeKey)) throw new Error("unsafe_identity");
          result[safeKey] = safeValue;
        }
        return result;
      } finally {
        visited.delete(value);
      }
    };
    try {
      return { ok: true, value: walk(input, 0) };
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return {
        ok: false,
        code: message === "unsafe_identity" || message === "redaction_limit" ? message : "malformed_input",
      };
    }
  }

  dispose(): void {
    this.#exact.clear();
  }
  toJSON(): never {
    throw new Error("redactor_serialization_forbidden");
  }
}
