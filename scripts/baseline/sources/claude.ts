// Claude Code session transcripts (<claudeProjects>/<project>/<session>.jsonl, top level only;
// subagent transcripts under <session>/subagents/ are not owner sessions). Read-only.
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  asArray,
  asObject,
  asString,
  expandHome,
  inWindow,
  isDir,
  isProbePath,
  listDir,
  type Config,
  type Json,
  type Window,
} from "../lib/io.ts";

export type Origin = "human" | "scheduled" | "notification" | "other";

export interface ClaudeMessage {
  readonly session: string;
  readonly cwd: string;
  readonly ts: string;
  readonly origin: Origin;
  readonly kind: "text" | "cmd";
  readonly text: string;
}

export interface ClaudeToolUse {
  readonly session: string;
  readonly cwd: string;
  readonly ts: string;
  readonly name: string;
  readonly command: string;
  readonly skill: string;
}

export interface ClaudeSession {
  readonly id: string;
  readonly cwd: string;
  readonly probe: boolean;
}

export interface ClaudeData {
  readonly sessions: ClaudeSession[];
  readonly messages: ClaudeMessage[];
  readonly toolUses: ClaudeToolUse[];
  readonly subagentFiles: number;
  readonly malformedLines: number;
}

const SYSTEM_TEXT = /^(Caveat:|<local-command|<bash-|<task-notification|<system-reminder)/;

/** Owner-visible text of a user record, normalised like the original mining (slash command → "cmd args"). */
export function userText(record: Json): { kind: "text" | "cmd"; text: string } | undefined {
  if (record["type"] !== "user" || record["isMeta"] === true) return undefined;
  if (record["isCompactSummary"] === true || record["isSidechain"] === true) return undefined;
  const content = asObject(record["message"])?.["content"];
  const parts =
    typeof content === "string"
      ? [content]
      : asArray(content)
          .map(asObject)
          .filter((block) => block?.["type"] === "text")
          .map((block) => asString(block?.["text"]) ?? "");
  let text = parts.join("\n").trim();
  if (text === "" || text.includes("[Request interrupted")) return undefined;
  const command = /<command-name>(.*?)<\/command-name>/s.exec(text);
  if (command !== null) {
    const args = /<command-args>(.*?)<\/command-args>/s.exec(text)?.[1] ?? "";
    return { kind: "cmd", text: `${command[1] ?? ""} ${args}`.trim() };
  }
  if (SYSTEM_TEXT.test(text)) return undefined;
  text = text.replace(/<system-reminder>.*?<\/system-reminder>/gs, "").trim();
  return text === "" ? undefined : { kind: "text", text };
}

/** Who produced a user record: the owner, a scheduled wakeup (/loop, ScheduleWakeup), a task notification. */
export function originOf(record: Json): Origin {
  const turnOrigin = asString(record["turnOrigin"]);
  if (turnOrigin === "scheduled" || record["wakeupSource"] !== undefined) return "scheduled";
  if (turnOrigin === "task_notification" || record["promptSource"] === "system") return "notification";
  if (turnOrigin === "human" || turnOrigin === undefined) return "human";
  return "other";
}

function toolUsesOf(record: Json): { name: string; command: string; skill: string }[] {
  if (record["type"] !== "assistant") return [];
  return asArray(asObject(record["message"])?.["content"])
    .map(asObject)
    .filter((block) => block?.["type"] === "tool_use")
    .map((block) => {
      const input = asObject(block?.["input"]) ?? {};
      return {
        name: asString(block?.["name"]) ?? "",
        command: asString(input["command"]) ?? "",
        skill: asString(input["skill"]) ?? "",
      };
    });
}

export function loadClaude(config: Config, window: Window): ClaudeData {
  const root = expandHome(config.history.claudeProjects);
  const data: ClaudeData = { sessions: [], messages: [], toolUses: [], subagentFiles: 0, malformedLines: 0 };
  let malformed = 0;
  let subagents = 0;
  for (const project of listDir(root)) {
    const dir = path.join(root, project);
    if (!isDir(dir)) continue;
    for (const name of listDir(dir)) {
      const full = path.join(dir, name);
      if (isDir(full)) {
        subagents += listDir(path.join(full, "subagents")).filter((f) => f.endsWith(".jsonl")).length;
        continue;
      }
      if (!name.endsWith(".jsonl")) continue;
      const session = name.slice(0, -".jsonl".length);
      let cwd = "";
      let seen = false;
      for (const line of readFileSync(full, "utf8").split("\n")) {
        const isUser = line.includes('"type":"user"');
        const isTool = line.includes('"type":"assistant"') && line.includes('"tool_use"');
        if (!isUser && !isTool) continue;
        let record: Json | undefined;
        try {
          record = asObject(JSON.parse(line));
        } catch {
          malformed += 1;
        }
        if (record === undefined) continue;
        const ts = asString(record["timestamp"]) ?? "";
        if (!inWindow(window, ts)) continue;
        cwd = cwd || (asString(record["cwd"]) ?? "");
        for (const use of toolUsesOf(record)) data.toolUses.push({ session, cwd, ts, ...use });
        const user = userText(record);
        if (user === undefined) continue;
        seen = true;
        data.messages.push({ session, cwd, ts, origin: originOf(record), ...user });
      }
      if (seen) data.sessions.push({ id: session, cwd, probe: isProbePath(cwd || project, config.probePathPatterns) });
    }
  }
  return { ...data, subagentFiles: subagents, malformedLines: malformed };
}
