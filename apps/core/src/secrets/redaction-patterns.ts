/** One grammar shared by whole-value and incremental redaction. */
export const ASSIGNMENT_LABELS = [
  "password",
  "passwd",
  "secret",
  "token",
  ...[
    "api|key",
    "access|token",
    "refresh|token",
    "client|secret",
    "auth|token",
    "db|password",
    "session|token",
    "private|key",
    "secret|key",
    "access|key",
    "signing|key",
  ].flatMap((parts) =>
    ["", "_", "-"]
      .map((separator) => parts.replace("|", separator))
      .concat(parts.replace(/\|([a-z])/, (_match, letter: string) => letter.toUpperCase())),
  ),
] as const;
const HEADER_LABELS = ["authorization", "proxy-authorization", "cookie", "set-cookie"] as const;
const PROVIDER_PREFIXES = ["sk-", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "AKIA", "AIza"] as const;
const LABELS = new Set<string>([...ASSIGNMENT_LABELS, ...HEADER_LABELS]);
export const sensitiveKey = (key: string): boolean => {
  const normalized = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .replaceAll("-", "_")
    .toLowerCase();
  return (
    LABELS.has(key.toLowerCase()) ||
    /^[A-Z_][A-Z0-9_]*_KEY$/.test(key) ||
    /^[a-z_][a-z0-9_]*_(?:token|secret|password|passwd|api_key)$/.test(normalized)
  );
};
export interface Span {
  readonly start: number;
  readonly end: number;
  readonly contextStart?: number;
}
export interface PatternScan {
  readonly spans: Span[];
  readonly pending: number;
}

function lineEnd(text: string, start: number): number {
  const offset = text.slice(start).search(/[\r\n]/);
  return offset < 0 ? text.length : start + offset;
}
/** Quotes may be plain or escaped by an enclosing JSON string. Unterminated values mask to EOL. */
function valueEnd(text: string, start: number, header: boolean): { end: number; pending: boolean } {
  const limit = lineEnd(text, start);
  let quoteAt = start;
  while (text[quoteAt] === "\\") quoteAt += 1;
  const quote = text[quoteAt];
  if (quote === '"' || quote === "'") {
    const level = quoteAt - start;
    let slashes = 0;
    for (let i = quoteAt + 1; i < limit; i += 1) {
      const char = text[i];
      if (char === "\\") {
        slashes += 1;
        continue;
      }
      if (char === quote && slashes % (2 * (level + 1)) === level) return { end: i + 1, pending: false };
      slashes = 0;
    }
    return { end: limit, pending: limit === text.length };
  }
  if (header) return { end: limit, pending: limit === text.length };
  const delimiter = text.slice(start, limit).search(/[\s,;}\]]/);
  const end = delimiter < 0 ? limit : start + delimiter;
  return { end, pending: end === text.length };
}

export function scanPatterns(text: string, eof = false): PatternScan {
  const spans: Span[] = [];
  let pending = text.length;
  // Preserve an unfinished CLI prefix before its label arrives.
  const dash = /--?$/.exec(text);
  if (dash) pending = dash.index;
  const lower = text.toLowerCase();
  let coveredUntil = 0;
  for (const token of text.matchAll(/[A-Za-z_][A-Za-z0-9_-]*/g)) {
    if (token.index < coveredUntil) continue;
    const tokenLower = token[0].toLowerCase();
    const flag =
      text.slice(Math.max(0, token.index - 2), token.index) === "--" &&
      (token.index === 2 || /[\s"']/.test(text[token.index - 3] ?? ""));
    const tokenContext = flag ? token.index - 2 : token.index;
    // Any unfinished env identifier may acquire a sensitive suffix in a later chunk.
    if (
      token.index + token[0].length === text.length &&
      (!eof ||
        sensitiveKey(token[0]) ||
        [...ASSIGNMENT_LABELS, ...HEADER_LABELS, ...PROVIDER_PREFIXES].some(
          (label) => label.toLowerCase().startsWith(tokenLower) || tokenLower.startsWith(label.toLowerCase()),
        ))
    )
      pending = Math.min(pending, tokenContext);
    let labelText = token[0];
    let labelIndex = token.index;
    if (!sensitiveKey(labelText)) {
      // Check bounded suffix alternatives once, rather than rescanning every hyphen suffix.
      const suffix = [...ASSIGNMENT_LABELS, ...HEADER_LABELS].find((label) => tokenLower.endsWith(`-${label}`));
      const lastPart = token[0].slice(token[0].lastIndexOf("-") + 1);
      if (suffix) labelText = token[0].slice(-suffix.length);
      else if (sensitiveKey(lastPart)) labelText = lastPart;
      else continue;
      labelIndex += token[0].length - labelText.length;
    }
    const label = { 0: labelText, index: labelIndex };
    let context = flag ? tokenContext : label.index;
    while (context > 0 && /["'\\]/.test(text[context - 1] ?? "")) context -= 1;
    let cursor = label.index + label[0].length;
    while (text[cursor] === "\\") cursor += 1;
    if (text[cursor] === '"' || text[cursor] === "'") cursor += 1;
    const afterLabel = cursor;
    while (text[cursor] === " " || text[cursor] === "\t") cursor += 1;
    const separated = cursor > afterLabel;
    // Quoted subscripts carry the same credential-key grammar as JSON objects.
    if (text[cursor] === "]") {
      cursor += 1;
      while (text[cursor] === " " || text[cursor] === "\t") cursor += 1;
    }
    if (cursor === text.length) {
      pending = Math.min(pending, context);
      continue;
    }
    if (text[cursor] === ":" || text[cursor] === "=") {
      const operator = text.slice(cursor, cursor + 2);
      cursor += operator === ":=" || operator === "=>" ? 2 : 1;
    } else if (!flag || !separated) continue;
    while (text[cursor] === " " || text[cursor] === "\t") cursor += 1;
    const value = valueEnd(
      text,
      cursor,
      HEADER_LABELS.some((name) => name === label[0].toLowerCase()),
    );
    if (value.end > cursor) spans.push({ start: cursor, end: value.end, contextStart: context });
    coveredUntil = value.end;
    if (value.pending) pending = Math.min(pending, context);
  }
  for (const match of text.matchAll(
    /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{20,})/g,
  ))
    spans.push({ start: match.index, end: match.index + match[0].length });
  for (const match of text.matchAll(
    /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )?PRIVATE KEY-----|$)/g,
  )) {
    const end = match.index + match[0].length;
    spans.push({ start: match.index, end, contextStart: match.index });
    if (!/-----END (?:[A-Z]+ )?PRIVATE KEY-----$/.test(match[0])) pending = Math.min(pending, match.index);
  }
  for (const prefix of [...PROVIDER_PREFIXES, "-----BEGIN "]) {
    for (let size = Math.min(prefix.length, text.length); size > 0; size -= 1) {
      if (lower.endsWith(prefix.slice(0, size).toLowerCase())) {
        pending = Math.min(pending, text.length - size);
        break;
      }
    }
  }
  // A still-unfinished PEM header must not release its beginning before PRIVATE KEY is known.
  const pem = text.lastIndexOf("-----BEGIN ");
  if (pem >= 0 && !text.slice(pem).includes("\n") && !text.slice(pem + 11).includes("-----"))
    pending = Math.min(pending, pem);
  return { spans, pending };
}
