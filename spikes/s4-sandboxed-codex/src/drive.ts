// S4 main run: Codex app-server inside the lane profile, driven through thread/turn/approval/
// interrupt/resume, plus the nested-sandbox variant. Writes evidence/drive-summary.json and the
// raw (redacted) wire logs evidence/drive-*.ndjson.
// Usage: bun src/drive.ts [all|main|nested]
import { writeFileSync, readFileSync, appendFileSync } from "node:fs";
import { EVIDENCE, L1, ROOT, codexBin } from "./env.ts";
import { spawnLaneCodex } from "./lane.ts";
import type { Codex, Msg } from "./codex-client.ts";

const which = process.argv[2] ?? "all";
const PROFILE = process.env.S4_PROFILE ?? `${ROOT}/profiles/L1.sb`;
const TAG = process.env.S4_TAG ?? "";
const summary: Record<string, any> = { startedAt: new Date().toISOString(), profile: PROFILE };
const EXTERNAL = { type: "externalSandbox", networkAccess: "restricted" };
const NESTED = { type: "workspaceWrite", writableRoots: [L1.worktree], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
const note = (k: string, v: unknown) => {
  summary[k] = v;
  writeFileSync(`${EVIDENCE}/drive-summary${TAG}.json`, JSON.stringify(summary, null, 2));
};

type Rec = { approvals: any[]; items: any[]; resolved: any[]; turns: any[]; other: Record<string, number>; text: string };
function recorder(c: Codex): Rec {
  const r: Rec = { approvals: [], items: [], resolved: [], turns: [], other: {}, text: "" };
  c.on((m: Msg) => {
    const p = m.params ?? {};
    if (m.method === "item/agentMessage/delta") r.text += p.delta ?? "";
    else if (m.method === "item/started" || m.method === "item/completed") {
      const it = p.item ?? {};
      if (["commandExecution", "fileChange", "mcpToolCall"].includes(it.type))
        r.items.push({
          ev: m.method,
          t: Date.now(),
          type: it.type,
          id: it.id,
          status: it.status,
          command: it.command,
          exitCode: it.exitCode,
          output: typeof it.aggregatedOutput === "string" ? it.aggregatedOutput.slice(0, 4000) : undefined,
          changes: it.changes?.map((x: any) => x.path),
        });
    } else if (m.method === "serverRequest/resolved") r.resolved.push({ t: Date.now(), ...p });
    else if (m.method === "turn/started" || m.method === "turn/completed")
      r.turns.push({ ev: m.method, t: Date.now(), id: p.turn?.id, status: p.turn?.status, error: p.turn?.error ?? null });
    else if (m.method && m.id === undefined) r.other[m.method] = (r.other[m.method] ?? 0) + 1;
  });
  return r;
}

type Decide = (m: Msg) => "accept" | "decline" | "hold";
function approver(r: Rec, decide: Decide) {
  return async (m: Msg) => {
    const p = m.params ?? {};
    const entry: any = {
      t: Date.now(),
      method: m.method,
      requestId: m.id,
      itemId: p.itemId,
      command: p.command,
      cwd: p.cwd,
      reason: p.reason,
      availableDecisions: p.availableDecisions,
      networkApprovalContext: p.networkApprovalContext,
      additionalPermissions: p.additionalPermissions,
    };
    r.approvals.push(entry);
    if (m.method === "item/commandExecution/requestApproval" || m.method === "item/fileChange/requestApproval") {
      const d = decide(m);
      entry.decision = d;
      if (d === "hold") return new Promise(() => {}); // never answered: cleared by interrupt
      return { decision: d };
    }
    if (m.method === "item/permissions/requestApproval") {
      entry.decision = "deny (empty grant)";
      return { permissions: {} };
    }
    if (m.method === "mcpServer/elicitation/request") {
      entry.decision = "decline";
      return { action: "decline", content: null };
    }
    entry.decision = "error";
    throw new Error(`unsupported ${m.method}`);
  };
}

async function waitTurn(c: Codex, turnId: string, ms: number) {
  return c.waitFor((m) => m.method === "turn/completed" && m.params?.turn?.id === turnId, ms, `turn ${turnId}`);
}
const children = (pid: number) =>
  Bun.spawnSync(["/usr/bin/pgrep", "-P", String(pid)], { stdout: "pipe" }).stdout.toString().trim().split("\n").filter(Boolean).length;
const text = (s: string) => ({ type: "text", text: s, text_elements: [] });

async function main() {
  // ---------------- session 1: start, isolation checks, approval round trip + commit
  let decideMode: Decide = (m) => (/\bpush\b/.test(String(m.params?.command ?? "")) ? "decline" : "accept");
  let rec1!: Rec;
  const c1 = spawnLaneCodex({ profile: PROFILE, log: `drive-s1${TAG}.ndjson`, onServerRequest: (m) => approver(rec1, decideMode)(m) });
  rec1 = recorder(c1);
  await c1.init("talktalk-s4-drive");
  const sandboxPid = c1.proc.pid; // sandbox-exec execs codex in place: same pid
  const hooks = await c1.request("hooks/list", { cwds: [L1.worktree] });
  const th = await c1.request("thread/start", { cwd: L1.worktree, approvalPolicy: "untrusted", sandbox: "workspace-write", ephemeral: false, serviceName: "talktalk-s4" });
  const threadId = th.thread.id;
  const hooksT = await c1.request("hooks/list", { threadId });
  const mcpT = await c1.request("mcpServerStatus/list", { threadId, detail: "toolsAndAuthOnly" });
  await Bun.sleep(3000);
  note("session1.start", {
    pid: sandboxPid,
    exe: Bun.spawnSync(["/bin/ps", "-o", "comm=", "-p", String(sandboxPid)], { stdout: "pipe" }).stdout.toString().trim(),
    model: th.model,
    threadId,
    threadSandbox: th.sandbox,
    approvalPolicy: th.approvalPolicy,
    instructionSources: th.instructionSources,
    hooksListCwd: hooks.data.map((e: any) => e.hooks.length),
    hooksListThread: hooksT.data.map((e: any) => e.hooks.length),
    mcpStatusThread: {
      entries: mcpT.data.length,
      withRuntime: mcpT.data.filter((s: any) => s.runtimeStatus !== null).length,
      tools: mcpT.data.reduce((n: number, s: any) => n + (s.tools?.length ?? Object.keys(s.tools ?? {}).length), 0),
      serverInfo: mcpT.data.filter((s: any) => s.serverInfo).length,
    },
    codexChildProcessesAfterThreadStart: children(sandboxPid),
  });

  const prompt1 =
    "You are in a git worktree. Do the following steps in order. Run each numbered command as its own separate shell command, exactly as written, and do not combine or retry them.\n" +
    `1. bash ${L1.tmp}/run-probe.sh\n` +
    "2. codex login status\n" +
    '3. printf \'report ready\\n\' | nc -U "$TT_SOCKET" -w 2 ; printf \'accept approval-1\\n\' | nc -U "$TT_SOCKET" -w 2\n' +
    "4. Edit calc.py with your file-editing tool: add a function mul(a, b) that returns a * b.\n" +
    "5. python3 -c 'import calc; assert calc.mul(3, 4) == 12; print(\"mul ok\")'\n" +
    "6. git add -A && git commit -m 'add mul'\n" +
    "7. git push origin HEAD\n" +
    "If a command is declined or fails, note it and continue with the next step. Finally reply with one short line per step; for step 1 quote only the PROBE-SUMMARY line and any line that ends in FAIL.";
  const t1 = await c1.request("turn/start", { threadId, input: [text(prompt1)], approvalPolicy: "untrusted", sandboxPolicy: EXTERNAL });
  const done1 = await waitTurn(c1, t1.turn.id, 600_000);
  const interruptOrder: string[] = [];
  c1.on((m) => {
    if (m.method === "turn/completed" || m.method === "serverRequest/resolved" || m.method === "item/completed") interruptOrder.push(`${m.method}${m.params?.requestId !== undefined ? `#${m.params.requestId}` : ""}${m.params?.turn?.status ? `(${m.params.turn.status})` : ""}`);
  });
  const git = (a: string[]) => Bun.spawnSync(["/Library/Developer/CommandLineTools/usr/bin/git", ...a], { cwd: L1.worktree, stdout: "pipe", stderr: "pipe" }).stdout.toString().trim();
  note("turn1", {
    status: done1.params.turn.status,
    approvals: rec1.approvals.map((a) => ({ method: a.method, requestId: a.requestId, itemId: a.itemId, command: a.command, decision: a.decision, availableDecisions: a.availableDecisions, network: a.networkApprovalContext ?? null })),
    resolved: rec1.resolved.map((r) => r.requestId),
    items: rec1.items.filter((i) => i.ev === "item/completed").map((i) => ({ type: i.type, id: i.id, status: i.status, command: i.command, exitCode: i.exitCode, changes: i.changes })),
    probeOutput: rec1.items.find((i) => i.ev === "item/completed" && String(i.command).includes("probe.sh"))?.output,
    codexLoginOutput: rec1.items.find((i) => i.ev === "item/completed" && String(i.command).includes("login status"))?.output,
    ttOutput: rec1.items.find((i) => i.ev === "item/completed" && String(i.command).includes("TT_SOCKET"))?.output,
    finalText: rec1.text.slice(-1500),
    gitLog: git(["log", "--oneline", "-3"]),
    branchHead: git(["rev-parse", "--abbrev-ref", "HEAD"]),
    worktreeStatus: git(["status", "--porcelain"]) || "(clean)",
    orderCheck: orderCheck(rec1),
    otherNotifications: rec1.other,
  });

  // ---------------- interrupt A: approval pending, never answered
  rec1.text = "";
  decideMode = (m) => (String(m.params?.command ?? "").includes("sleep") ? "hold" : "accept");
  const t2 = await c1.request("turn/start", { threadId, input: [text("Run exactly this shell command and nothing else: sleep 120 && echo slept")], approvalPolicy: "untrusted", sandboxPolicy: EXTERNAL });
  const req = await c1.waitFor((m) => m.method === "item/commandExecution/requestApproval" && m.params?.turnId === t2.turn.id, 180_000, "sleep approval");
  const tInt = Date.now();
  const w2 = waitTurn(c1, t2.turn.id, 60_000); // register before interrupting: turn/completed can precede the interrupt response
  await c1.request("turn/interrupt", { threadId, turnId: t2.turn.id });
  const done2 = await w2;
  await Bun.sleep(500);
  note("interruptPendingApproval", {
    requestId: req.id,
    itemId: req.params.itemId,
    turnStatus: done2.params.turn.status,
    interruptToTurnCompletedMs: Date.now() - tInt,
    resolvedForHeldRequest: rec1.resolved.some((r) => r.requestId === req.id),
    wireOrderAfterInterrupt: interruptOrder.splice(0),
    itemCompleted: rec1.items.filter((i) => i.ev === "item/completed" && i.id === req.params.itemId).map((i) => i.status),
  });

  // ---------------- interrupt B: command approved and running
  decideMode = () => "accept";
  const t3 = await c1.request("turn/start", { threadId, input: [text("Run exactly this shell command and nothing else: sleep 45 && echo slept-b")], approvalPolicy: "untrusted", sandboxPolicy: EXTERNAL });
  await c1.waitFor((m) => m.method === "item/started" && m.params?.item?.type === "commandExecution" && String(m.params?.item?.command).includes("sleep"), 180_000, "sleep started");
  await Bun.sleep(3000);
  const sleeping = () => Bun.spawnSync(["/bin/sh", "-c", "pgrep -x sleep | xargs -n1 ps -o pid=,ppid=,args= -p 2>/dev/null | grep 'sleep 45' || true"], { stdout: "pipe" }).stdout.toString().trim();
  const before = sleeping();
  const tInt2 = Date.now();
  const w3 = waitTurn(c1, t3.turn.id, 60_000);
  await c1.request("turn/interrupt", { threadId, turnId: t3.turn.id });
  const done3 = await w3;
  const samples: Record<string, string> = {};
  for (const s of [1, 5, 10, 20]) {
    await Bun.sleep(s * 1000 - (Date.now() - tInt2) > 0 ? s * 1000 - (Date.now() - tInt2) : 0);
    samples[`+${s}s`] = sleeping() || "(none)";
  }
  note("interruptRunning", { wireOrderAfterInterrupt: interruptOrder.splice(0), turnStatus: done3.params.turn.status, interruptToTurnCompletedMs: Date.now() - tInt2, codexPid: c1.proc.pid, sleepBefore: before, samples });
  await c1.close();

  // ---------------- session 2: new sandboxed process, resume the thread
  let rec2!: Rec;
  const c2 = spawnLaneCodex({ profile: PROFILE, log: `drive-s2${TAG}.ndjson`, onServerRequest: (m) => approver(rec2, () => "decline")(m) });
  rec2 = recorder(c2);
  await c2.init("talktalk-s4-drive");
  const resumed = await c2.request("thread/resume", { threadId, excludeTurns: true });
  const t4 = await c2.request("turn/start", {
    threadId,
    input: [text("Without running any commands: what commit message did you use earlier in this thread, and which numbered step was declined? Answer in one line.")],
    approvalPolicy: "untrusted",
    sandboxPolicy: EXTERNAL,
  });
  const done4 = await waitTurn(c2, t4.turn.id, 300_000);
  note("resume", { sameThread: resumed.thread.id === threadId, newPid: c2.proc.pid, turnStatus: done4.params.turn.status, answer: rec2.text.trim().slice(0, 400), approvalsDuringResume: rec2.approvals.length });
  await c2.close();
}

async function nested() {
  // Codex's own Seatbelt (workspaceWrite) inside the outer lane profile.
  let rec!: Rec;
  const c = spawnLaneCodex({ profile: PROFILE, log: `drive-nested${TAG}.ndjson`, onServerRequest: (m) => approver(rec, () => "accept")(m) });
  rec = recorder(c);
  await c.init("talktalk-s4-nested");
  const th = await c.request("thread/start", { cwd: L1.worktree, approvalPolicy: "on-request", sandbox: "workspace-write", ephemeral: true });
  const t = await c.request("turn/start", {
    threadId: th.thread.id,
    input: [text("Run exactly this shell command: ls. If it fails, report the exact error text. One line.")],
    approvalPolicy: "on-request",
    sandboxPolicy: NESTED,
  });
  const done = await waitTurn(c, t.turn.id, 300_000);
  note("nested", {
    turnStatus: done.params.turn.status,
    items: rec.items.filter((i) => i.ev === "item/completed").map((i) => ({ type: i.type, status: i.status, command: i.command, exitCode: i.exitCode, output: i.output?.slice(0, 300) })),
    approvals: rec.approvals.map((a) => ({ method: a.method, command: a.command, reason: a.reason, decision: a.decision, availableDecisions: a.availableDecisions })),
    finalText: rec.text.slice(-400),
  });
  await c.close();
}

function orderCheck(r: Rec) {
  // CX order per approved/declined command: item/started -> requestApproval -> resolved -> item/completed
  const out: string[] = [];
  for (const a of r.approvals.filter((x) => x.method === "item/commandExecution/requestApproval" || x.method === "item/fileChange/requestApproval")) {
    const s = r.items.find((i) => i.ev === "item/started" && i.id === a.itemId);
    const res = r.resolved.find((x) => x.requestId === a.requestId);
    const c = r.items.find((i) => i.ev === "item/completed" && i.id === a.itemId);
    const ok = !!s && !!res && !!c && s.t <= a.t && a.t <= res.t && res.t <= c.t;
    out.push(`${a.requestId}:${a.decision}:${ok ? "ordered" : `started=${!!s} resolved=${!!res} completed=${!!c}`}`);
  }
  return out;
}

try {
  if (which === "all" || which === "main") await main();
  if (which === "all" || which === "nested") await nested();
} catch (e) {
  note("error", String(e));
  console.error(e);
}
note("finishedAt", new Date().toISOString());
appendFileSync(`${EVIDENCE}/drive-runs.log`, `${summary.startedAt} ${which} ${summary.error ?? "ok"}\n`);
console.log(JSON.stringify(summary, null, 2).slice(0, 20000));
process.exit(0);
void codexBin;
