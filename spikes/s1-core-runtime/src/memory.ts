// Check 6 — core memory: idle, and with three concurrent agent sessions (Claude, Codex, agy) open.
// Measures the core process only (RSS via ps + process.memoryUsage, phys footprint via `footprint`);
// agent child processes are reported separately because they are not core memory.
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as acp from "@agentclientprotocol/sdk";
import { claudeBaseOptions } from "./claude.ts";
import { openCodex } from "./codex.ts";
import { spawnAcp, kill } from "./acp.ts";
import type { ThreadStartResponse } from "./codex-protocol/v2/ThreadStartResponse.ts";
import type { TurnStartResponse } from "./codex-protocol/v2/TurnStartResponse.ts";
import { makeLogger, makeWorkspace, sleep, withTimeout, writeResult, type CheckResult } from "./util.ts";

async function sh(args: string[]) {
  const p = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
  const [out] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  return out;
}

async function rssKB(pid: number): Promise<number> {
  return Number((await sh(["/bin/ps", "-o", "rss=", "-p", String(pid)])).trim()) || 0;
}

async function footprintMB(pid: number): Promise<number | null> {
  const out = await sh(["/usr/bin/footprint", "-p", String(pid), "--noCategories"]);
  const m = out.match(/Footprint:\s*([\d.]+)\s*(KB|MB|GB|B)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Math.round((m[2] === "GB" ? n * 1024 : m[2] === "MB" ? n : m[2] === "KB" ? n / 1024 : n / 1048576) * 10) / 10;
}

/** Descendants of the core (agent CLIs and their helpers), grouped by the direct child's executable name. */
async function descendants(root: number): Promise<{ pids: number[]; byAgentMB: Record<string, number> }> {
  const rows = (await sh(["/bin/ps", "-Ao", "pid=,ppid=,rss=,comm="]))
    .trim()
    .split("\n")
    .map((l) => {
      const [pid, ppid, rss, ...comm] = l.trim().split(/\s+/);
      return { pid: Number(pid), ppid: Number(ppid), rss: Number(rss), comm: comm.join(" ").split("/").pop() ?? "" };
    });
  const pids: number[] = [];
  const byAgentMB: Record<string, number> = {};
  const walk = (p: number, group: string | null) => {
    for (const r of rows)
      if (r.ppid === p) {
        if (r.comm === "ps") continue;
        const g = group ?? r.comm;
        pids.push(r.pid);
        byAgentMB[g] = Math.round(((byAgentMB[g] ?? 0) + r.rss / 1024) * 10) / 10;
        walk(r.pid, g);
      }
  };
  walk(root, null);
  return { pids, byAgentMB };
}

async function snapshot(label: string) {
  Bun.gc(true);
  const pid = process.pid;
  const { pids: kids, byAgentMB } = await descendants(pid);
  const kidsKB = Object.values(byAgentMB).reduce((a, b) => a + b, 0) * 1024;
  return {
    label,
    coreRssMB: Math.round((await rssKB(pid)) / 102.4) / 10,
    coreHeapMB: Math.round(process.memoryUsage().heapUsed / 104857.6) / 10,
    coreFootprintMB: await footprintMB(pid),
    childProcs: kids.length,
    childrenRssMB: Math.round(kidsKB / 102.4) / 10,
    childrenRssByAgentMB: byAgentMB,
  };
}

export async function runMemory(): Promise<CheckResult> {
  const log = makeLogger("memory");
  const result: CheckResult = { check: "6-memory", pass: false, steps: {}, notes: [] };
  const wsC = makeWorkspace("mem-claude");
  const wsX = makeWorkspace("mem-codex");
  const wsA = makeWorkspace("mem-agy");
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const cleanups: (() => void | Promise<void>)[] = [];
  let peakRss = 0;
  try {
    await sleep(1500);
    const idle = await snapshot("idle");
    log("snapshot", idle);

    const sampler = setInterval(async () => {
      const r = await rssKB(process.pid);
      if (r > peakRss) peakRss = r;
    }, 250);
    cleanups.push(() => clearInterval(sampler));

    const prompt = "Without using any tools, list the numbers 1 to 30 separated by spaces.";

    // Claude: streaming-input mode keeps the CLI process (session) alive until we release it.
    const claudeReady = (async () => {
      let resolveTurn!: () => void;
      const turnDone = new Promise<void>((r) => (resolveTurn = r));
      async function* input(): AsyncGenerator<SDKUserMessage> {
        yield { type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null } as SDKUserMessage;
        await hold;
      }
      const q = query({ prompt: input(), options: { ...claudeBaseOptions(wsC.dir), canUseTool: async () => ({ behavior: "deny", message: "no tools" }) } });
      cleanups.push(() => q.close());
      void (async () => {
        try {
          for await (const m of q) if (m.type === "result") resolveTurn();
        } catch (e) {
          log("claude.error", String(e));
        }
      })();
      await turnDone;
      log("claude", "turn done, session held open");
    })();

    // Codex: one app-server, one thread, one turn; process held open.
    const codexReady = (async () => {
      const s = await openCodex(wsX.dir, log, () => "decline");
      cleanups.push(() => s.server.close());
      const th = await s.server.request<ThreadStartResponse, "thread/start">("thread/start", { cwd: wsX.dir, approvalPolicy: "untrusted", sandbox: "read-only" });
      const t = await s.server.request<TurnStartResponse, "turn/start">("turn/start", { threadId: th.thread.id, input: [{ type: "text", text: prompt, text_elements: [] }] });
      await s.waitTurn(t.turn.id);
      log("codex", "turn done, thread held open");
    })();

    // agy over ACP: session open, one prompt, connection held open.
    const agyReady = new Promise<void>((resolve, reject) => {
      const { app, stream, harness } = spawnAcp("agy", wsA.dir, log, () => "reject");
      cleanups.push(() => kill(harness.child));
      app
        .connectWith(stream, async (ctx) => {
          await ctx.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
          const s = await ctx.request(acp.methods.agent.session.new, { cwd: wsA.dir, mcpServers: [] });
          await ctx.request(acp.methods.agent.session.prompt, { sessionId: s.sessionId, prompt: [{ type: "text", text: prompt }] });
          log("agy", "turn done, session held open");
          resolve();
          await hold;
        })
        .catch(reject);
    });

    await withTimeout(Promise.all([claudeReady, codexReady, agyReady]), 300_000, "three sessions");
    const samples = [];
    for (let i = 0; i < 4; i++) {
      samples.push(await snapshot(`3-sessions-open#${i}`));
      await sleep(750);
    }
    for (const s of samples) log("snapshot", s);
    const open = samples[samples.length - 1]!;
    result.steps.idleRssMB = idle.coreRssMB;
    result.steps.idleFootprintMB = idle.coreFootprintMB ?? "n/a";
    result.steps.threeSessionsRssMB = open.coreRssMB;
    result.steps.threeSessionsFootprintMB = open.coreFootprintMB ?? "n/a";
    result.steps.peakRssDuringTurnsMB = Math.round(peakRss / 102.4) / 10;
    result.steps.childProcs = open.childProcs;
    result.steps.childrenRssMB = open.childrenRssMB;
    result.notes.push(`children RSS by agent (MB, includes each agent's own helpers/MCP servers): ${JSON.stringify(open.childrenRssByAgentMB)}`);
    result.pass = true; // recording check: pass = numbers captured
  } catch (e) {
    log("error", String(e));
    result.notes.push(`error: ${String(e)}`);
  } finally {
    release();
    await sleep(200);
    for (const c of cleanups.reverse()) {
      try {
        await c();
      } catch {}
    }
    wsC.cleanup();
    wsX.cleanup();
    wsA.cleanup();
  }
  log("RESULT", result);
  writeResult(result);
  return result;
}
