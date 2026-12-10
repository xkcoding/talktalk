// Protected locations: other agents' homes and other apps' data (AGENTS.md N1, docs/security.md S2).
import fs from "node:fs";
import path from "node:path";

const existsSync = fs.existsSync;
const realpathSync = fs.realpathSync;

const AGENT_HOME_ENTRIES = [".claude", ".claude.json", ".codex", ".gemini", ".omp", ".agents"] as const;

/** Protected roots under each given home directory. */
export function protectedRoots(homes: readonly string[]): string[] {
  const roots: string[] = [];
  for (const home of homes) {
    for (const entry of AGENT_HOME_ENTRIES) roots.push(path.join(home, entry));
    roots.push(path.join(home, "Library", "Application Support"));
  }
  return roots;
}

// APFS is case-insensitive by default: ~/.Claude is ~/.claude. Match case-insensitively on every
// platform: the guard fails closed, and Linux CI must enforce the same rule as macOS, the product platform.
const normalise = (p: string): string => p.toLowerCase();

function realpathOfExistingPrefix(absolute: string): string {
  let current = absolute;
  const rest: string[] = [];
  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return absolute;
    rest.unshift(path.basename(current));
    current = parent;
  }
  return path.join(realpathSync(current), ...rest);
}

function variants(p: string): string[] {
  const absolute = path.resolve(p);
  return [...new Set([absolute, realpathOfExistingPrefix(absolute)].map(normalise))];
}

export function isProtectedPath(target: string, roots: readonly string[]): boolean {
  const targets = variants(target);
  for (const root of roots) {
    for (const r of variants(root)) {
      for (const t of targets) {
        if (t === r || t.startsWith(r + path.sep)) return true;
      }
    }
  }
  return false;
}

/** Extracts a filesystem path from a path-like argument, or undefined. */
export function toPath(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value instanceof URL) return value.protocol === "file:" ? decodeURIComponent(value.pathname) : undefined;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return undefined;
}
