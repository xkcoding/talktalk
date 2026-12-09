// Check 1 — Claude Code via the official Agent SDK.
// start session, stream events, canUseTool deny once + allow once, resume by session id.
import { query, type CanUseTool, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeLogger, makeWorkspace, which, writeResult, type CheckResult } from "./util.ts";

export type ClaudeTurnStats = { messages: number; streamEvents: number; types: Record<string, number> };

function count(stats: ClaudeTurnStats, m: SDKMessage) {
  stats.messages++;
  const key = m.type === "system" ? `system:${(m as { subtype?: string }).subtype}` : m.type;
  stats.types[key] = (stats.types[key] ?? 0) + 1;
  if (m.type === "stream_event") stats.streamEvents++;
}

export function claudeBaseOptions(cwd: string) {
  return {
    cwd,
    pathToClaudeCodeExecutable: which("claude"),
    permissionMode: "default" as const, // keep manual approvals routed to canUseTool
    settingSources: [] as [], // isolation: do not load the user's allow rules, hooks, or CLAUDE.md
    includePartialMessages: true,
    maxTurns: 6,
    env: { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "talktalk-spike-s1/0.0.0" },
  };
}

export async function runClaude(): Promise<CheckResult> {
  const log = makeLogger("claude");
  const ws = makeWorkspace("claude");
  const result: CheckResult = { check: "1-claude", pass: false, steps: {}, notes: [] };
  log("workspace", ws.dir);
  try {
    const decisions: { tool: string; decision: string; input: string }[] = [];
    const canUseTool: CanUseTool = async (toolName, input, opts) => {
      const decision = decisions.length === 0 ? "deny" : "allow";
      decisions.push({ tool: toolName, decision, input: JSON.stringify(input).slice(0, 120) });
      log("canUseTool", { toolName, decision, toolUseID: opts.toolUseID, requestId: opts.requestId, input });
      if (decision === "deny") return { behavior: "deny", message: "Denied by talktalk spike (first request)." };
      return { behavior: "allow", updatedInput: input }; // per-request; no updatedPermissions → nothing persisted
    };

    const stats: ClaudeTurnStats = { messages: 0, streamEvents: 0, types: {} };
    let sessionId: string | undefined;
    let firstResult = "";
    const q1 = query({
      prompt:
        "Use the Write tool to create a.txt containing 'a'. Then, as a separate Write tool call, create b.txt containing 'b'. " +
        "If a tool call is denied, do not retry it; just continue with the next file. Finally reply with one short line.",
      options: { ...claudeBaseOptions(ws.dir), canUseTool },
    });
    for await (const m of q1) {
      count(stats, m);
      if (m.type === "system" && m.subtype === "init") {
        sessionId = m.session_id;
        log("init", { session_id: m.session_id, model: m.model, claude_code_version: m.claude_code_version, permissionMode: m.permissionMode, cwd: m.cwd, tools: m.tools.length });
      } else if (m.type === "assistant") {
        for (const block of m.message.content) {
          if (block.type === "tool_use") log("assistant.tool_use", { name: block.name, input: block.input });
          if (block.type === "text") log("assistant.text", block.text);
        }
      } else if (m.type === "result") {
        firstResult = m.subtype === "success" ? m.result : m.subtype;
        log("result", { subtype: m.subtype, session_id: m.session_id, num_turns: m.num_turns, cost_usd: m.total_cost_usd, duration_ms: m.duration_ms });
      }
    }
    log("turn1.stats", stats);
    const aExists = existsSync(join(ws.dir, "a.txt"));
    const bExists = existsSync(join(ws.dir, "b.txt"));
    log("files", { "a.txt": aExists, "b.txt": bExists, bContent: bExists ? readFileSync(join(ws.dir, "b.txt"), "utf8") : null });
    result.steps.started = !!sessionId;
    result.steps.streamed = stats.streamEvents > 0;
    result.steps.streamEvents = stats.streamEvents;
    result.steps.permissionRequests = decisions.length;
    result.steps.denyHonored = decisions[0]?.decision === "deny" && !aExists;
    result.steps.allowHonored = decisions[1]?.decision === "allow" && bExists;

    // Resume the same session by id in a fresh query (new CLI process).
    const stats2: ClaudeTurnStats = { messages: 0, streamEvents: 0, types: {} };
    let resumedId: string | undefined;
    let resumeText = "";
    const q2 = query({
      prompt: "Without using any tools: which file creations in this conversation were denied and which succeeded? One line.",
      options: { ...claudeBaseOptions(ws.dir), resume: sessionId, canUseTool },
    });
    for await (const m of q2) {
      count(stats2, m);
      if (m.type === "system" && m.subtype === "init") resumedId = m.session_id;
      if (m.type === "result") {
        resumeText = m.subtype === "success" ? m.result : m.subtype;
        log("resume.result", { subtype: m.subtype, session_id: m.session_id, text: resumeText });
      }
    }
    log("turn2.stats", stats2);
    result.steps.resumedSameSession = resumedId === sessionId;
    result.steps.resumeRemembers = /a\.txt/i.test(resumeText) && /b\.txt/i.test(resumeText);
    result.notes.push(`turn1 result: ${firstResult.slice(0, 160)}`, `resume answer: ${resumeText.slice(0, 200)}`);
    result.pass =
      !!result.steps.started && !!result.steps.streamed && !!result.steps.denyHonored && !!result.steps.allowHonored &&
      !!result.steps.resumedSameSession && !!result.steps.resumeRemembers;
  } catch (e) {
    log("error", String(e));
    result.notes.push(`error: ${String(e)}`);
  } finally {
    ws.cleanup();
  }
  log("RESULT", result);
  writeResult(result);
  return result;
}
