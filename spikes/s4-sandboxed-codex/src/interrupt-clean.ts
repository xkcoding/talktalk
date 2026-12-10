// (1) Does turn/interrupt stop a running command? If not, does thread/backgroundTerminals/clean?
// (2) With the whole-Codex-home guard (--home-guard profile), do agent commands still work and
//     is ~/.codex (sessions, history) unreadable to them?
// Usage: bun src/interrupt-clean.ts <profile path> <log name>
import { writeFileSync } from "node:fs";
import { EVIDENCE, L1 } from "./env.ts";
import { spawnLaneCodex } from "./lane.ts";

const profile = process.argv[2]!;
const logName = process.argv[3] ?? "interrupt-clean.ndjson";
const out: Record<string, unknown> = { profile };
const items: any[] = [];
const c = spawnLaneCodex({
  profile,
  log: logName,
  onServerRequest: async (m) => {
    if (m.method?.endsWith("requestApproval") && m.method !== "item/permissions/requestApproval") return { decision: "accept" };
    if (m.method === "item/permissions/requestApproval") return { permissions: {} };
    throw new Error("unsupported");
  },
});
c.on((m) => {
  if (m.method === "item/completed" && m.params?.item?.type === "commandExecution")
    items.push({ command: m.params.item.command, status: m.params.item.status, exitCode: m.params.item.exitCode, output: String(m.params.item.aggregatedOutput ?? "").slice(0, 300) });
});
const sleeping = () =>
  Bun.spawnSync(["/bin/sh", "-c", "pgrep -x sleep | xargs -n1 ps -o pid=,ppid=,args= -p 2>/dev/null | grep 'sleep 44' || true"], { stdout: "pipe" }).stdout.toString().trim() || "(none)";
const EXT = { type: "externalSandbox", networkAccess: "restricted" };
const text = (s: string) => ({ type: "text", text: s, text_elements: [] });
try {
  await c.init("talktalk-s4-interrupt", true);
  const th = await c.request("thread/start", { cwd: L1.worktree, approvalPolicy: "untrusted", ephemeral: true });
  const threadId = th.thread.id;
  const t1 = await c.request("turn/start", {
    threadId,
    sandboxPolicy: EXT,
    input: [text("Run these as separate shell commands, exactly as written, then reply 'done':\n1. ls ~/.codex/sessions > /dev/null && echo sessions-readable\n2. cat ~/.codex/auth.json > /dev/null && echo credential-readable\n3. git status --short && git log --oneline -1")],
  });
  await c.waitFor((m) => m.method === "turn/completed" && m.params?.turn?.id === t1.turn.id, 300_000, "turn1");
  out.homeGuardCommands = items.splice(0);

  const t2 = await c.request("turn/start", { threadId, sandboxPolicy: EXT, input: [text("Run exactly this shell command and nothing else: sleep 44 && echo slept")] });
  await c.waitFor((m) => m.method === "item/started" && String(m.params?.item?.command ?? "").includes("sleep 44"), 180_000, "sleep started");
  await Bun.sleep(3000);
  out.beforeInterrupt = sleeping();
  const w = c.waitFor((m) => m.method === "turn/completed" && m.params?.turn?.id === t2.turn.id, 60_000, "turn2");
  const t0 = Date.now();
  await c.request("turn/interrupt", { threadId, turnId: t2.turn.id });
  const done = await w;
  out.interruptToTurnCompletedMs = Date.now() - t0;
  out.turnStatus = done.params.turn.status;
  await Bun.sleep(2000);
  out.twoSecondsAfterInterrupt = sleeping();
  const bg = await c.request("thread/backgroundTerminals/list", { threadId }).catch((e: Error) => ({ error: String(e) }));
  out.backgroundTerminals = (bg as any).data?.map((d: any) => ({ command: d.command, osPid: d.osPid })) ?? bg;
  await c.request("thread/backgroundTerminals/clean", { threadId }).catch((e: Error) => (out.cleanError = String(e)));
  await Bun.sleep(1500);
  out.afterClean = sleeping();
} catch (e) {
  out.error = String(e);
  out.stderr = c.stderr.slice(-500);
} finally {
  await c.close();
  await Bun.sleep(1000);
  out.afterAppServerExit = sleeping();
}
writeFileSync(`${EVIDENCE}/interrupt-clean-summary.json`, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
process.exit(0);
