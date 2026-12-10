// Check 2 — Codex app-server over stdio with generated types.
// thread/start + turn/start, stream events, answer approval requests (decline once, then accept), resume.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CodexAppServer } from "./codex-client.ts";
import type { InitializeResponse } from "./codex-protocol/InitializeResponse.ts";
import type { ServerNotification } from "./codex-protocol/ServerNotification.ts";
import type { ServerRequest } from "./codex-protocol/ServerRequest.ts";
import type { ThreadStartResponse } from "./codex-protocol/v2/ThreadStartResponse.ts";
import type { ThreadResumeResponse } from "./codex-protocol/v2/ThreadResumeResponse.ts";
import type { TurnStartResponse } from "./codex-protocol/v2/TurnStartResponse.ts";
import type { Turn } from "./codex-protocol/v2/Turn.ts";
import type { CommandExecutionRequestApprovalResponse } from "./codex-protocol/v2/CommandExecutionRequestApprovalResponse.ts";
import type { FileChangeRequestApprovalResponse } from "./codex-protocol/v2/FileChangeRequestApprovalResponse.ts";
import { makeLogger, makeWorkspace, withTimeout, writeResult, type CheckResult } from "./util.ts";

type Log = ReturnType<typeof makeLogger>;

export type CodexSession = {
  server: CodexAppServer;
  approvals: { method: string; decision: string; detail: string }[];
  counts: Record<string, number>;
  waitTurn: (turnId: string) => Promise<Turn>;
  agentText: () => string;
};

/** Spawn app-server, handshake, and wire approval/notification handlers. decide(n) picks the n-th approval's answer. */
export async function openCodex(cwd: string, log: Log, decide: (n: number) => "accept" | "decline"): Promise<CodexSession> {
  const approvals: CodexSession["approvals"] = [];
  const counts: Record<string, number> = {};
  const turnWaiters = new Map<string, (t: Turn) => void>();
  const completed = new Map<string, Turn>();
  let text = "";
  const server = new CodexAppServer(
    {
      onNotification: (n: ServerNotification) => {
        counts[n.method] = (counts[n.method] ?? 0) + 1;
        if (n.method === "item/agentMessage/delta") text += n.params.delta;
        else if (n.method === "item/started" || n.method === "item/completed")
          log(n.method, { type: n.params.item.type, item: n.params.item });
        else if (n.method === "turn/started") log("turn/started", { turnId: n.params.turn.id });
        else if (n.method === "turn/completed") {
          log("turn/completed", { turnId: n.params.turn.id, status: n.params.turn.status, error: n.params.turn.error });
          completed.set(n.params.turn.id, n.params.turn);
          turnWaiters.get(n.params.turn.id)?.(n.params.turn);
        } else if (n.method === "error" || n.method === "warning" || n.method === "configWarning") log(n.method, n.params);
      },
      onServerRequest: async (r: ServerRequest) => {
        if (r.method === "item/commandExecution/requestApproval" || r.method === "item/fileChange/requestApproval") {
          const decision = decide(approvals.length);
          approvals.push({ method: r.method, decision, detail: JSON.stringify(r.params).slice(0, 200) });
          log("approval.request", { id: r.id, method: r.method, params: r.params });
          log("approval.answer", { id: r.id, decision });
          if (r.method === "item/commandExecution/requestApproval")
            return { decision } satisfies CommandExecutionRequestApprovalResponse;
          return { decision } satisfies FileChangeRequestApprovalResponse;
        }
        log("server.request.unhandled", { method: r.method });
        throw new Error(`unsupported server request ${r.method}`);
      },
      onStderr: (s) => log("stderr", s.trim().slice(0, 300)),
    },
    cwd,
  );
  const init = await withTimeout(
    server.request<InitializeResponse, "initialize">("initialize", {
      clientInfo: { name: "talktalk-spike-s1", title: "talktalk S1 spike", version: "0.0.0" },
      capabilities: { experimentalApi: false, requestAttestation: false },
    }),
    30_000,
    "codex initialize",
  );
  log("initialize", { userAgent: init.userAgent, platformOs: init.platformOs });
  server.notify("initialized");
  return {
    server,
    approvals,
    counts,
    agentText: () => text,
    waitTurn: (turnId) => {
      const done = completed.get(turnId);
      if (done) return Promise.resolve(done);
      return withTimeout(new Promise<Turn>((r) => turnWaiters.set(turnId, r)), 240_000, `codex turn ${turnId}`);
    },
  };
}

export async function runCodex(): Promise<CheckResult> {
  const log = makeLogger("codex");
  const ws = makeWorkspace("codex");
  const result: CheckResult = { check: "2-codex", pass: false, steps: {}, notes: [] };
  log("workspace", ws.dir);
  try {
    // --- session 1: start, stream, approvals
    const s1 = await openCodex(ws.dir, log, (n) => (n === 0 ? "decline" : "accept"));
    const started = await s1.server.request<ThreadStartResponse, "thread/start">("thread/start", {
      cwd: ws.dir,
      approvalPolicy: "untrusted",
      sandbox: "read-only",
      ephemeral: false,
    });
    const threadId = started.thread.id;
    log("thread/start", { threadId, model: started.model, approvalPolicy: started.approvalPolicy, sandbox: started.sandbox });
    const t1 = await s1.server.request<TurnStartResponse, "turn/start">("turn/start", {
      threadId,
      input: [
        {
          type: "text",
          text_elements: [],
          text:
            "Create a.txt containing 'a'. Then, as a separate action, create b.txt containing 'b'. " +
            "If an action is declined, do not retry it; continue with the next file. Finally reply with one short line.",
        },
      ],
    });
    const turn1 = await s1.waitTurn(t1.turn.id);
    const aExists = existsSync(join(ws.dir, "a.txt"));
    const bExists = existsSync(join(ws.dir, "b.txt"));
    log("files", { "a.txt": aExists, "b.txt": bExists, bContent: bExists ? readFileSync(join(ws.dir, "b.txt"), "utf8") : null });
    log("turn1.counts", s1.counts);
    log("turn1.text", s1.agentText());
    result.steps.started = !!threadId;
    result.steps.streamed = (s1.counts["item/agentMessage/delta"] ?? 0) > 0;
    result.steps.deltas = s1.counts["item/agentMessage/delta"] ?? 0;
    result.steps.approvalRequests = s1.approvals.length;
    result.steps.approvalKinds = [...new Set(s1.approvals.map((a) => a.method.split("/")[1]))].join(",");
    result.steps.declineHonored = s1.approvals[0]?.decision === "decline" && !aExists;
    result.steps.acceptHonored = s1.approvals.some((a) => a.decision === "accept") && bExists;
    result.steps.turn1Status = turn1.status;
    await s1.server.close();

    // --- session 2: new app-server process, resume by thread id
    const s2 = await openCodex(ws.dir, log, () => "decline");
    const resumed = await s2.server.request<ThreadResumeResponse, "thread/resume">("thread/resume", {
      threadId,
      approvalPolicy: "untrusted",
      sandbox: "read-only",
      excludeTurns: true,
    });
    log("thread/resume", { threadId: resumed.thread.id, model: resumed.model });
    const t2 = await s2.server.request<TurnStartResponse, "turn/start">("turn/start", {
      threadId,
      input: [
        { type: "text", text_elements: [], text: "Without running anything: which file creations in this thread were declined and which succeeded? One line." },
      ],
    });
    const turn2 = await s2.waitTurn(t2.turn.id);
    const answer = s2.agentText();
    log("resume.answer", { status: turn2.status, text: answer });
    await s2.server.close();
    result.steps.resumedSameThread = resumed.thread.id === threadId;
    result.steps.resumeRemembers = /a\.txt/i.test(answer) && /b\.txt/i.test(answer);
    result.notes.push(`turn1 text: ${s1.agentText().slice(0, 160)}`, `resume answer: ${answer.slice(0, 200)}`);
    result.pass =
      !!result.steps.started && !!result.steps.streamed && !!result.steps.declineHonored && !!result.steps.acceptHonored &&
      !!result.steps.resumedSameThread && !!result.steps.resumeRemembers;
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
