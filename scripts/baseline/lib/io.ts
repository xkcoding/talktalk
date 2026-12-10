// Read-only I/O for the baseline miner: config, window, JSONL, directory walks, SQLite, zstd.
// Nothing here writes outside scripts/baseline/out/ (owner authorization 2026-12-10, AGENTS.md N1).
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface Config {
  window: { start: string; end: string };
  authorPattern: string;
  repos: { searchRoots: string[]; maxDepth: number; publicPrefixes: string[] };
  history: {
    claudeProjects: string;
    codexHome: string;
    ompSessions: string;
    ompHistoryDb: string;
    piSessions: string;
    agyHome: string;
    herdrServerLog: string;
    digestAutomation: string;
  };
  probePathPatterns: string[];
  originalMining: { excludedClaudeSession: string };
}

export interface Window {
  readonly startMs: number;
  readonly endMs: number;
}

export const BASELINE_DIR = path.resolve(import.meta.dir, "..");

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function requireString(object: Json | undefined, key: string): string {
  const value = object?.[key];
  if (typeof value !== "string") throw new Error(`config.json: "${key}" must be a string`);
  return value;
}

/** Validates config.json (no casts: every field is checked). */
export function parseConfig(raw: unknown): Config {
  const root = asObject(raw);
  const window = asObject(root?.["window"]);
  const repos = asObject(root?.["repos"]);
  const history = asObject(root?.["history"]);
  const original = asObject(root?.["originalMining"]);
  const maxDepth = repos?.["maxDepth"];
  if (typeof maxDepth !== "number") throw new Error('config.json: "repos.maxDepth" must be a number');
  return {
    window: { start: requireString(window, "start"), end: requireString(window, "end") },
    authorPattern: requireString(root, "authorPattern"),
    repos: {
      searchRoots: strings(repos?.["searchRoots"]),
      maxDepth,
      publicPrefixes: strings(repos?.["publicPrefixes"]),
    },
    history: {
      claudeProjects: requireString(history, "claudeProjects"),
      codexHome: requireString(history, "codexHome"),
      ompSessions: requireString(history, "ompSessions"),
      ompHistoryDb: requireString(history, "ompHistoryDb"),
      piSessions: requireString(history, "piSessions"),
      agyHome: requireString(history, "agyHome"),
      herdrServerLog: requireString(history, "herdrServerLog"),
      digestAutomation: requireString(history, "digestAutomation"),
    },
    probePathPatterns: strings(root?.["probePathPatterns"]),
    originalMining: { excludedClaudeSession: requireString(original, "excludedClaudeSession") },
  };
}

export function loadConfig(file = path.join(BASELINE_DIR, "config.json")): Config {
  return parseConfig(JSON.parse(readFileSync(file, "utf8")));
}

export function windowOf(config: Config): Window {
  return { startMs: Date.parse(config.window.start), endMs: Date.parse(config.window.end) };
}

/** True when an ISO timestamp or epoch-ms value falls in [start, end). */
export function inWindow(window: Window, at: string | number | undefined): boolean {
  if (at === undefined) return false;
  const ms = typeof at === "number" ? at : Date.parse(at);
  return Number.isFinite(ms) && ms >= window.startMs && ms < window.endMs;
}

/** `~/x` → `<home>/x`. The home directory comes from the OS user record, not $HOME. */
export function expandHome(p: string): string {
  if (p === "~") return os.userInfo().homedir;
  return p.startsWith("~/") ? path.join(os.userInfo().homedir, p.slice(2)) : p;
}

export function isProbePath(p: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => p.includes(pattern));
}

/** Parsed JSON lines; malformed lines are counted, not thrown. */
export function parseJsonl(text: string): { rows: unknown[]; malformed: number } {
  const rows: unknown[] = [];
  let malformed = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      malformed += 1;
    }
  }
  return { rows, malformed };
}

export function readText(file: string): string {
  const bytes = readFileSync(file);
  return file.endsWith(".zst") ? Buffer.from(Bun.zstdDecompressSync(bytes)).toString("utf8") : bytes.toString("utf8");
}

export function listDir(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).toSorted() : [];
}

export function isDir(p: string): boolean {
  return existsSync(p) && statSync(p).isDirectory();
}

/** Files under `dir` (depth-limited) whose name passes `keep`, sorted. */
export function walkFiles(dir: string, keep: (name: string) => boolean, maxDepth = 6): string[] {
  const out: string[] = [];
  const visit = (current: string, depth: number) => {
    for (const name of listDir(current)) {
      const full = path.join(current, name);
      if (isDir(full)) {
        if (depth < maxDepth) visit(full, depth + 1);
      } else if (keep(name)) out.push(full);
    }
  };
  visit(dir, 0);
  return out.toSorted();
}

/** Opens a SQLite file without taking locks or touching its WAL (immutable URI). */
export function openReadOnly(file: string): Database | undefined {
  if (!existsSync(file)) return undefined;
  return new Database(`file:${file}?immutable=1`, { readonly: true });
}

/** Narrowing helpers for untyped JSON. */
export type Json = Record<string, unknown>;
export const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const asObject = (value: unknown): Json | undefined => (isJson(value) ? value : undefined);
export const asString = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
