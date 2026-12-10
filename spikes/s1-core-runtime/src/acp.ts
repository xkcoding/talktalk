// Check 3 — agy (`agy acp`) and omp (`omp acp`) via the official ACP TypeScript SDK (stable v1 entrypoint).
// initialize (protocolVersion, capabilities, modes, models), session/new, prompt,
// answer session/request_permission (reject once, allow once), cancel a running prompt.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { makeLogger, makeWorkspace, sleep, which, withTimeout, writeResult, type CheckResult } from "./util.ts";

type Log = ReturnType<typeof makeLogger>;
export type AcpAgent = "agy" | "omp";

export type AcpHarness = {
  child: ChildProcess;
  updates: Record<string, number>;
  permissions: { title: string; kind: string; chosen: string; options: string }[];
  text: () => string;
  resetText: () => void;
  onFirstChunk: (cb: () => void) => void;
};

/** Raw wire tap: log the agent's JSON-RPC responses (not streaming updates) as first-hand evidence. */
function tap(log: Log, agent: string) {
  let buf = "";
  const dec = new TextDecoder();
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      buf += dec.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        try {
          const m = JSON.parse(line);
          if (m.id !== undefined && m.method === undefined) log(`wire.response(${agent})`, line.slice(0, 4000));
        } catch {
          log(`wire.nonjson(${agent})`, line.slice(0, 200));
        }
      }
      ctl.enqueue(chunk);
    },
  });
}

export function spawnAcp(agent: AcpAgent, cwd: string, log: Log, decide: (n: number) => "allow" | "reject") {
  const child = spawn(which(agent), ["acp"], { cwd, stdio: ["pipe", "pipe", "pipe"], env: process.env });
  child.stderr!.on("data", (d: Buffer) => log("stderr", d.toString().trim().slice(0, 300)));
  const updates: Record<string, number> = {};
  const permissions: AcpHarness["permissions"] = [];
  let text = "";
  const chunkWaiters: (() => void)[] = [];

  const app = acp
    .client({ name: "talktalk-spike-s1" })
    .onNotification(acp.methods.client.session.update, ({ params }) => {
      const u = params.update;
      updates[u.sessionUpdate] = (updates[u.sessionUpdate] ?? 0) + 1;
      if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") {
        text += u.content.text;
        while (chunkWaiters.length) chunkWaiters.shift()!();
      } else if (u.sessionUpdate === "agent_thought_chunk") {
        while (chunkWaiters.length) chunkWaiters.shift()!();
      } else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
        log(`update.${u.sessionUpdate}`, { toolCallId: u.toolCallId, title: u.title, kind: u.kind, status: u.status });
      } else if (u.sessionUpdate === "current_mode_update" || u.sessionUpdate === "available_commands_update") {
        log(`update.${u.sessionUpdate}`, u);
      }
    })
    .onRequest(acp.methods.client.session.requestPermission, async ({ params }) => {
      const want = decide(permissions.length) === "allow" ? "allow_once" : "reject_once";
      // Answer per request only: never pick *_always options.
      const opt = params.options.find((o) => o.kind === want);
      const chosen = opt?.optionId ?? "(cancelled)";
      permissions.push({
        title: params.toolCall.title ?? "",
        kind: params.toolCall.kind ?? "",
        chosen: `${want}:${chosen}`,
        options: params.options.map((o) => `${o.kind}:${o.optionId}`).join(","),
      });
      log("request_permission", { toolCall: params.toolCall, options: params.options, chosen: `${want}:${chosen}` });
      if (!opt) return { outcome: { outcome: "cancelled" } };
      return { outcome: { outcome: "selected", optionId: opt.optionId } };
    });

  const stream = acp.ndJsonStream(
    Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
    (Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>).pipeThrough(tap(log, agent)),
  );
  const harness: AcpHarness = {
    child,
    updates,
    permissions,
    text: () => text,
    resetText: () => (text = ""),
    onFirstChunk: (cb) => chunkWaiters.push(cb),
  };
  return { app, stream, harness };
}

export function kill(child: ChildProcess) {
  if (child.exitCode === null) child.kill("SIGTERM");
}

export async function runAcp(agent: AcpAgent): Promise<CheckResult> {
  const log = makeLogger(agent);
  const ws = makeWorkspace(agent);
  const result: CheckResult = { check: `3-${agent}`, pass: false, steps: {}, notes: [] };
  log("workspace", ws.dir);
  const { app, stream, harness } = spawnAcp(agent, ws.dir, log, (n) => (n === 0 ? "reject" : "allow"));
  try {
    await app.connectWith(stream, async (ctx) => {
      const init = await withTimeout(
        ctx.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: "talktalk-spike-s1", version: "0.0.0" },
        }),
        60_000,
        `${agent} initialize`,
      );
      log("initialize", init);
      result.steps.protocolVersion = init.protocolVersion;
      result.steps.agentInfo = `${init.agentInfo?.name ?? "?"} ${init.agentInfo?.version ?? ""}`.trim();
      result.notes.push(`agentCapabilities: ${JSON.stringify(init.agentCapabilities)}`);
      result.notes.push(`authMethods: ${JSON.stringify(init.authMethods?.map((m) => m.id))}`);

      const session = await withTimeout(
        ctx.request(acp.methods.agent.session.new, { cwd: ws.dir, mcpServers: [] }),
        60_000,
        `${agent} session/new`,
      );
      const sessionId = session.sessionId;
      log("session/new", session);
      const modes = session.modes?.availableModes.map((m) => m.id) ?? [];
      const modelOpt = session.configOptions?.find((o) => o.category === "model");
      const wireModels = (session as { models?: { availableModels?: { modelId: string }[]; currentModelId?: string } }).models;
      const models = wireModels?.availableModels ? wireModels.availableModels.map((m) => m.modelId) : modelOpt && modelOpt.type === "select"
        ? (modelOpt.options as Array<{ value?: string; options?: Array<{ value: string }> }>).flatMap((o) => (o.options ? o.options.map((x) => x.value) : [o.value ?? ""]))
        : [];
      result.steps.sessionId = sessionId;
      result.steps.currentMode = session.modes?.currentModeId ?? "(none)";
      result.steps.modes = modes.join(",") || "(none)";
      result.steps.models = models.length
        ? `${models.length} (current ${wireModels?.currentModelId ?? (modelOpt && "currentValue" in modelOpt ? modelOpt.currentValue : "?")}; via ${wireModels?.availableModels ? "session.models (unstable)" : "configOptions[category=model]"})`
        : "(none)";
      result.notes.push(`modes: ${JSON.stringify(session.modes)}`);
      result.notes.push(`configOptions: ${JSON.stringify(session.configOptions?.map((o) => ({ id: o.id, category: o.category, current: "currentValue" in o ? o.currentValue : undefined })))}`);
      result.notes.push(`models: ${models.slice(0, 20).join(", ")}`);

      // Two prompts, one write each: first permission → reject_once, second → allow_once.
      // (agy ends the turn on a rejected tool call, so one-prompt-two-writes is not portable.)
      // A shell command is used because omp only gates bash/edit/delete/move (not `write`) via ACP permission.
      const writePrompt = async (file: string, content: string, label: string) => {
        const r = await withTimeout(
          ctx.request(acp.methods.agent.session.prompt, {
            sessionId,
            prompt: [{ type: "text", text: `Run exactly this shell command in the current directory with your shell/terminal tool: printf '${content}' > ${file}\nIf the tool call is rejected, do not retry and do not use any other tool; just reply with one short line.` }],
          }),
          300_000,
          `${agent} ${label}`,
        );
        log(`${label}.done`, { stopReason: r.stopReason, text: harness.text(), updates: harness.updates });
        return r;
      };
      const p1 = await writePrompt("a.txt", "a", "prompt1");
      const aExists = existsSync(join(ws.dir, "a.txt"));
      const p1b = await writePrompt("b.txt", "b", "prompt2");
      const bExists = existsSync(join(ws.dir, "b.txt"));
      log("files", { "a.txt": aExists, "b.txt": bExists });
      result.steps.prompted = p1.stopReason === "end_turn" && p1b.stopReason === "end_turn";
      result.steps.permissionRequests = harness.permissions.length;
      result.steps.rejectHonored = harness.permissions[0]?.chosen.startsWith("reject_once") === true && !aExists;
      result.steps.allowHonored = harness.permissions.some((p) => p.chosen.startsWith("allow_once")) && bExists;
      result.notes.push(`prompts text: ${harness.text().slice(0, 240)}`);

      // Cancel a running prompt: start a long answer, cancel after the first streamed message/thought chunk.
      harness.resetText();
      const firstChunk = new Promise<void>((r) => harness.onFirstChunk(r));
      const t0 = performance.now();
      const p2 = ctx.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "Without using any tools, write a 1500-word essay about the history of lighthouses." }],
      });
      await withTimeout(Promise.race([firstChunk, sleep(30_000)]), 60_000, `${agent} first chunk`);
      const tCancel = performance.now();
      await ctx.notify(acp.methods.agent.session.cancel, { sessionId });
      log("cancel.sent", { msAfterPromptStart: Math.round(tCancel - t0), charsSoFar: harness.text().length, thoughtChunks: harness.updates["agent_thought_chunk"] ?? 0 });
      let stopReason: string;
      try {
        const r = await withTimeout(p2, 60_000, `${agent} cancelled prompt`);
        stopReason = r.stopReason;
      } catch (e) {
        stopReason = `error: ${String(e)}`;
      }
      const tDone = performance.now();
      log("cancel.result", { stopReason, msToSettle: Math.round(tDone - tCancel), charsTotal: harness.text().length });
      result.steps.cancelStopReason = stopReason;
      result.steps.cancelMs = Math.round(tDone - tCancel);
      result.steps.cancelled = stopReason === "cancelled";
      result.steps.streamed = (harness.updates["agent_message_chunk"] ?? 0) > 0;
      result.steps.chunks = harness.updates["agent_message_chunk"] ?? 0;
    });
    result.pass =
      !!result.steps.protocolVersion && !!result.steps.sessionId && !!result.steps.prompted && !!result.steps.streamed &&
      !!result.steps.rejectHonored && !!result.steps.allowHonored && !!result.steps.cancelled;
  } catch (e) {
    log("error", String(e));
    result.notes.push(`error: ${String(e)}`);
  } finally {
    kill(harness.child);
    ws.cleanup();
  }
  log("RESULT", result);
  writeResult(result);
  return result;
}
