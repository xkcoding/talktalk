// What a `bunfig.toml` makes `bun run` / `bun <file>` execute (cross-review round 2 N6). Read by a
// closed grammar: a top-level `preload` (one line, a string or an array of strings) names files that
// run before the entry point, and the digest binds their content; `[install*]` and `[test]` tables are
// read only by `bun install` and `bun test`, which are never resolvable, so their contents are skipped;
// a few top-level keys that name no code are allowed. Anything else (a `[run]` table, `define`,
// loaders, plugins, a multi-line value, a syntax this reader does not know) is unresolved.

const SAFE_TOP_LEVEL = new Set(["smol", "logLevel", "telemetry"]);
const SKIPPED_TABLE = /^(install(\..+)?|test)$/;
const HEADER = /^\[\s*([A-Za-z0-9_.-]+)\s*\]$/;
const KEY = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/;
const STRING = /^\s*(?:"([^"\\]*)"|'([^']*)')\s*(?:,|$)/;

/** A value without a trailing comment, or `undefined` when a `#` might sit inside a string. */
function stripComment(value: string): string | undefined {
  const hash = value.indexOf("#");
  if (hash === -1) return value.trim();
  const before = value.slice(0, hash);
  const quotes = (before.match(/["']/g) ?? []).length;
  return quotes % 2 === 0 ? before.trim() : undefined;
}

/** The strings of a one-line `"a"` or `["a", "b"]` value, or `undefined` for anything else. */
function strings(value: string): string[] | undefined {
  const array = value.startsWith("[") && value.endsWith("]");
  let rest = array ? value.slice(1, -1) : value;
  const found: string[] = [];
  while (rest.trim().length > 0) {
    const match = STRING.exec(rest);
    if (match === null) return undefined;
    found.push(match[1] ?? match[2] ?? "");
    rest = rest.slice(match[0].length);
  }
  return array || found.length === 1 ? found : undefined;
}

/** The preload files a `bunfig.toml` names (relative to its directory), or `undefined` if unresolved. */
export function bunfigPreloads(text: string): string[] | undefined {
  const preloads: string[] = [];
  let table: string | undefined;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      // Every `[` line must be a skipped table's header (a comment after it allowed); otherwise a
      // header this reader misread could hide a table it does not skip.
      const header = HEADER.exec(stripComment(line) ?? "");
      table = header?.[1];
      if (table === undefined || !SKIPPED_TABLE.test(table)) return undefined;
      continue;
    }
    if (table !== undefined) continue; // inside a skipped table
    const key = KEY.exec(line);
    const value = key === null ? undefined : stripComment(key[2] ?? "");
    if (key === null || value === undefined) return undefined;
    const name = key[1] ?? "";
    if (name === "preload") {
      const files = strings(value);
      if (files === undefined || files.some((file) => !file.startsWith("./") && !file.startsWith("../")))
        return undefined;
      preloads.push(...files);
    } else if (!SAFE_TOP_LEVEL.has(name)) return undefined;
  }
  return preloads;
}
