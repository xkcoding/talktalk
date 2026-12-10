// Codex: CLI prompt history (history.jsonl), the thread index (state_5.sqlite) and rollout files.
// All opened read-only; SQLite through an immutable URI (no locks, WAL untouched).
import { existsSync } from "node:fs";
import path from "node:path";

import {
  asArray,
  asObject,
  asString,
  expandHome,
  inWindow,
  isProbePath,
  openReadOnly,
  parseJsonl,
  readText,
  type Config,
  type Window,
} from "../lib/io.ts";

export interface HistoryRow {
  readonly session: string;
  readonly ts: string;
  readonly text: string;
}

export interface CodexThread {
  readonly id: string;
  readonly createdAt: string;
  readonly kind: "cli" | "desktop" | "exec" | "guardian" | "subagent" | "automation" | "other";
  readonly originator: string;
  readonly cwd: string;
  readonly probe: boolean;
  readonly rolloutPath: string;
}

export interface CodexData {
  readonly history: HistoryRow[];
  readonly threads: CodexThread[];
  /** Owner-typed Codex Desktop turns (turn_trigger = composer) and their texts. */
  readonly desktopTurns: { thread: string; ts: string; text: string }[];
  readonly missingRollouts: number;
}

export function loadHistory(file: string, window: Window): HistoryRow[] {
  if (!existsSync(file)) return [];
  return parseJsonl(readText(file))
    .rows.map(asObject)
    .flatMap((row) => {
      const ts = typeof row?.["ts"] === "number" ? new Date(row["ts"] * 1000).toISOString() : "";
      const text = asString(row?.["text"]);
      const session = asString(row?.["session_id"]);
      return text !== undefined && session !== undefined && inWindow(window, ts) ? [{ session, ts, text }] : [];
    });
}

interface ThreadRow {
  id: string;
  created_at: number;
  source: string;
  thread_source: string | null;
  originator: string | null;
  cwd: string | null;
  rollout_path: string | null;
}

export function threadKind(row: Pick<ThreadRow, "source" | "thread_source" | "originator">): CodexThread["kind"] {
  if (row.thread_source === "automation") return "automation";
  if (row.source.includes('"guardian"')) return "guardian";
  if (row.source.includes('"subagent"')) return "subagent";
  if (row.source === "cli") return "cli";
  if (row.source === "exec") return "exec";
  if (row.source === "vscode" && row.thread_source === "user") return "desktop";
  return "other";
}

function loadThreads(codexHome: string, config: Config, window: Window): CodexThread[] {
  const db = openReadOnly(path.join(codexHome, "state_5.sqlite"));
  if (db === undefined) return [];
  const rows = db
    .query<ThreadRow, [number, number]>(
      "select id, created_at, source, thread_source, originator, cwd, rollout_path from threads where created_at >= ? and created_at < ? order by created_at, id",
    )
    .all(window.startMs / 1000, window.endMs / 1000);
  db.close();
  return rows.map((row) => ({
    id: row.id,
    createdAt: new Date(row.created_at * 1000).toISOString(),
    kind: threadKind(row),
    originator: row.originator ?? "",
    cwd: row.cwd ?? "",
    probe: isProbePath(row.cwd ?? "", config.probePathPatterns),
    rolloutPath: row.rollout_path ?? "",
  }));
}

const SYSTEM_PREFIX =
  /^(<environment_context|# AGENTS\.md|<user_instructions|<permissions|<turn_aborted|<skill|<subagent_notification|<codex_internal)/;

/** Composer turns of one rollout: each `task_started` with turn_trigger=composer, paired with the next user message. */
export function composerTurns(rows: readonly unknown[], window: Window): { ts: string; text: string }[] {
  const turns: { ts: string; text: string }[] = [];
  let pending: string | undefined;
  for (const raw of rows) {
    const row = asObject(raw);
    const payload = asObject(row?.["payload"]);
    const ts = asString(row?.["timestamp"]) ?? "";
    if (row?.["type"] === "event_msg" && payload?.["type"] === "task_started") {
      const trigger = asObject(payload["turn_attribution"])?.["turn_trigger"];
      pending = trigger === "composer" && inWindow(window, ts) ? ts : undefined;
      continue;
    }
    if (pending === undefined || row?.["type"] !== "response_item") continue;
    if (payload?.["type"] !== "message" || payload["role"] !== "user") continue;
    const text = asArray(payload["content"])
      .map((part) => asString(asObject(part)?.["text"]) ?? "")
      .join(" ")
      .trim();
    if (text === "" || SYSTEM_PREFIX.test(text)) continue;
    turns.push({ ts: pending, text });
    pending = undefined;
  }
  return turns;
}

function resolveRollout(codexHome: string, rolloutPath: string): string | undefined {
  if (rolloutPath !== "" && existsSync(rolloutPath)) return rolloutPath;
  const archived = path.join(codexHome, "archived_sessions", path.basename(rolloutPath));
  for (const candidate of [archived, `${archived}.zst`]) if (existsSync(candidate)) return candidate;
  return undefined;
}

export function loadCodex(config: Config, window: Window): CodexData {
  const home = expandHome(config.history.codexHome);
  const threads = loadThreads(home, config, window);
  const desktopTurns: CodexData["desktopTurns"] = [];
  let missing = 0;
  for (const thread of threads) {
    if (thread.kind !== "desktop" || thread.probe) continue;
    const file = resolveRollout(home, thread.rolloutPath);
    if (file === undefined) {
      missing += 1;
      continue;
    }
    for (const turn of composerTurns(parseJsonl(readText(file)).rows, window)) {
      desktopTurns.push({ thread: thread.id, ...turn });
    }
  }
  return {
    history: loadHistory(path.join(home, "history.jsonl"), window),
    threads,
    desktopTurns,
    missingRollouts: missing,
  };
}
