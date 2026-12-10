// omp / pi session files, omp prompt history, agy conversation index, herdr server log. Read-only.
import { existsSync } from "node:fs";
import path from "node:path";

import { laneChangeName } from "../lib/classify.ts";
import {
  asArray,
  asObject,
  asString,
  expandHome,
  inWindow,
  isDir,
  isProbePath,
  listDir,
  openReadOnly,
  parseJsonl,
  readText,
  type Config,
  type Window,
} from "../lib/io.ts";

/** One session of a non-Codex coding agent, reduced to what the metrics need. */
export interface AgentSession {
  readonly agent: "omp" | "pi" | "agy";
  readonly id: string;
  readonly ts: string;
  readonly cwd: string;
  readonly probe: boolean;
  /** OpenSpec change applied by this session when it is a dispatched lane. */
  readonly laneChange: string | undefined;
  readonly firstPrompt: string;
  readonly verificationFailures: number;
}

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : asArray(content)
        .map((part) => asString(asObject(part)?.["text"]) ?? "")
        .join(" ");

/** Lane change from a `<repo>.lanes/<change>` worktree path. */
export const laneFromCwd = (cwd: string): string | undefined => /\.lanes\/([\w.-]+)/.exec(cwd)?.[1];

/** Reduces one omp/pi session file (records: session header, messages, custom goal messages). */
export function summarizePiLike(
  agent: "omp" | "pi",
  id: string,
  rows: readonly unknown[],
  probe: (cwd: string) => boolean,
) {
  let ts = "";
  let cwd = "";
  let firstPrompt = "";
  let goal = "";
  let failures = 0;
  for (const raw of rows) {
    const row = asObject(raw);
    if (row === undefined) continue;
    ts = ts || (asString(row["timestamp"]) ?? "");
    if (row["type"] === "session") cwd = asString(row["cwd"]) ?? cwd;
    if (row["type"] === "custom_message") goal = goal || textOf(row["content"]);
    const message = asObject(row["message"]);
    if (message?.["role"] !== "user") continue;
    const text = textOf(message["content"]).trim();
    firstPrompt = firstPrompt || text;
    if (text.startsWith("Verification failed")) failures += 1;
  }
  const session: AgentSession = {
    agent,
    id,
    ts,
    cwd,
    probe: probe(cwd),
    laneChange: laneChangeName(firstPrompt) ?? laneChangeName(goal) ?? laneFromCwd(cwd),
    firstPrompt,
    verificationFailures: failures,
  };
  return session;
}

function loadPiLike(agent: "omp" | "pi", root: string, config: Config, window: Window): AgentSession[] {
  const out: AgentSession[] = [];
  for (const dir of listDir(root)) {
    if (!isDir(path.join(root, dir))) continue;
    for (const file of listDir(path.join(root, dir))) {
      if (!file.endsWith(".jsonl")) continue;
      const rows = parseJsonl(readText(path.join(root, dir, file))).rows;
      const session = summarizePiLike(agent, file, rows, (cwd) => isProbePath(cwd, config.probePathPatterns));
      if (inWindow(window, session.ts)) out.push(session);
    }
  }
  return out;
}

interface AgyRow {
  conversation_id: string;
  title: string;
  last_modified_time: string;
  workspace_uris: string;
  nesting_depth: number;
}

/** agy stores `2026-11-27 09:33:40.779516+00:00`; normalise to an ISO string (empty when unparsable). */
export function agyTimestamp(value: string): string {
  const ms = Date.parse(value.replace(" ", "T"));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

function loadAgy(config: Config, window: Window): AgentSession[] {
  const db = openReadOnly(path.join(expandHome(config.history.agyHome), "conversation_summaries.db"));
  if (db === undefined) return [];
  const rows = db
    .query<AgyRow, []>(
      "select conversation_id, title, last_modified_time, workspace_uris, nesting_depth from conversation_summaries order by last_modified_time, conversation_id",
    )
    .all();
  db.close();
  return rows.flatMap((row) => {
    const ts = agyTimestamp(row.last_modified_time);
    if (!inWindow(window, ts) || row.nesting_depth > 0) return [];
    const cwd = row.workspace_uris;
    const session: AgentSession = {
      agent: "agy",
      id: row.conversation_id,
      ts,
      cwd,
      probe: isProbePath(cwd, config.probePathPatterns),
      laneChange: laneFromCwd(cwd) ?? laneChangeName(row.title.replaceAll("-", " ")),
      firstPrompt: row.title,
      verificationFailures: 0,
    };
    return [session];
  });
}

/** Prompts typed into omp's own prompt box (history.db), slash commands excluded. */
function ompTypedPrompts(config: Config, window: Window): { ts: string; cwd: string; text: string }[] {
  const db = openReadOnly(expandHome(config.history.ompHistoryDb));
  if (db === undefined) return [];
  const rows = db
    .query<{ created_at: number; cwd: string | null; prompt: string }, [number, number]>(
      "select created_at, cwd, prompt from history where created_at >= ? and created_at < ? order by id",
    )
    .all(window.startMs / 1000, window.endMs / 1000);
  db.close();
  return rows.map((row) => ({
    ts: new Date(row.created_at * 1000).toISOString(),
    cwd: row.cwd ?? "",
    text: row.prompt,
  }));
}

/** agy prompt history: owner prompts (not slash commands). */
function agyTypedPrompts(config: Config, window: Window): { ts: string; cwd: string; text: string }[] {
  const file = path.join(expandHome(config.history.agyHome), "history.jsonl");
  if (!existsSync(file)) return [];
  return parseJsonl(readText(file)).rows.flatMap((raw) => {
    const row = asObject(raw);
    const at = row?.["timestamp"];
    if (typeof at !== "number" || !inWindow(window, at)) return [];
    return [
      {
        ts: new Date(at).toISOString(),
        cwd: asString(row?.["workspace"]) ?? "",
        text: asString(row?.["display"]) ?? "",
      },
    ];
  });
}

export interface HerdrEvent {
  readonly ts: string;
  readonly method: string;
  readonly outcome: string;
}

/** herdr API calls (`api.request.complete` lines): which method, ok or error. */
export function parseHerdrLog(text: string, window: Window): HerdrEvent[] {
  const events: HerdrEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line.includes('event="api.request.complete"')) continue;
    const ts = line.slice(0, line.indexOf(" "));
    const method = /method="([\w.]+)"/.exec(line)?.[1];
    const outcome = /outcome="(\w+)"/.exec(line)?.[1] ?? "";
    if (method !== undefined && inWindow(window, ts)) events.push({ ts, method, outcome });
  }
  return events;
}

export interface AgentsData {
  readonly sessions: AgentSession[];
  readonly typedPrompts: { agent: "omp" | "agy"; ts: string; cwd: string; text: string }[];
  readonly herdr: HerdrEvent[];
}

export function loadAgents(config: Config, window: Window): AgentsData {
  const herdrLog = expandHome(config.history.herdrServerLog);
  return {
    sessions: [
      ...loadPiLike("omp", expandHome(config.history.ompSessions), config, window),
      ...loadPiLike("pi", expandHome(config.history.piSessions), config, window),
      ...loadAgy(config, window),
    ],
    typedPrompts: [
      ...ompTypedPrompts(config, window).map((p) => ({ agent: "omp" as const, ts: p.ts, cwd: p.cwd, text: p.text })),
      ...agyTypedPrompts(config, window).map((p) => ({ agent: "agy" as const, ts: p.ts, cwd: p.cwd, text: p.text })),
    ],
    herdr: existsSync(herdrLog) ? parseHerdrLog(readText(herdrLog), window) : [],
  };
}
