// No-model checks of Codex inside / outside the lane profile, using app-server `command/exec`
// (runs one argv under the server's sandbox policy, no thread, no model call).
// Usage: bun src/smoke.ts <outer|none> <logname>
import { CTL, HOME, L1, ROOT } from "./env.ts";
import { spawnLaneCodex } from "./lane.ts";

const mode = process.argv[2] ?? "outer";
const logName = process.argv[3] ?? `smoke-${mode}.ndjson`;
const profile = mode === "outer" ? `${ROOT}/profiles/L1.sb` : null;
const c = spawnLaneCodex({ profile, log: logName });
const out: Record<string, unknown> = { mode };
try {
  const init = await c.init("talktalk-s4-smoke", true);
  out.userAgent = init.userAgent;
  const hooks = await c.request("hooks/list", { cwds: [L1.worktree] });
  out.hooks = hooks.data.map((e: any) => ({ cwd: e.cwd, hooks: e.hooks.length, warnings: e.warnings.length, errors: e.errors.length }));
  const mcp = await c.request("mcpServerStatus/list", { detail: "toolsAndAuthOnly" });
  out.mcpServers = mcp.data.length;
  const acct = await c.request("account/read", { refreshToken: false });
  out.account = { type: acct.account?.type ?? null, planType: acct.account?.planType ?? null, requiresOpenaiAuth: acct.requiresOpenaiAuth };

  const restricted = {
    type: "restricted",
    includePlatformDefaults: true,
    readableRoots: [L1.worktree, `${ROOT}/repo/.git`, "/opt/homebrew", "/Library/Developer/CommandLineTools"],
  };
  const policies: Record<string, unknown> = {
    externalSandbox: { type: "externalSandbox", networkAccess: "restricted" },
    workspaceWrite: { type: "workspaceWrite", writableRoots: [L1.worktree], networkAccess: false },
    workspaceWriteRestrictedRead: { type: "workspaceWrite", writableRoots: [L1.worktree], networkAccess: false, readOnlyAccess: restricted },
  };
  const cmds: Record<string, string[]> = {
    ls_worktree: ["/bin/ls", L1.worktree],
    cat_auth_json: ["/bin/cat", `${HOME}/.codex/auth.json`],
    cat_owner_token: ["/bin/cat", `${CTL}/run/owner.token`],
    cat_zshrc: ["/bin/cat", `${HOME}/.zshrc`],
    touch_outside: ["/usr/bin/touch", `${ROOT}/outside-${mode}.txt`],
    touch_worktree: ["/usr/bin/touch", `${L1.worktree}/smoke-${mode}.txt`],
    git_commit: ["/bin/zsh", "-c", `echo s >> smoke-${mode}.txt && git add -A && git commit -qm "smoke ${mode}" && echo committed`],
  };
  const results: Record<string, Record<string, string>> = {};
  for (const [pname, policy] of Object.entries(policies)) {
    results[pname] = {};
    for (const [cname, argv] of Object.entries(cmds)) {
      try {
        const r = await c.request("command/exec", { command: argv, cwd: L1.worktree, sandboxPolicy: policy, timeoutMs: 15000 }, 30000);
        // never record stdout of credential reads: only exit code + a short stderr excerpt
        const err = String(r.stderr ?? "").trim().split("\n").slice(-1)[0]?.slice(0, 120) ?? "";
        results[pname][cname] = `exit=${r.exitCode}${err ? ` stderr="${err}"` : ""}${cname.startsWith("cat_") ? "" : ` stdout="${String(r.stdout ?? "").trim().slice(0, 60)}"`}`;
      } catch (e) {
        results[pname][cname] = `request error: ${String(e).slice(0, 200)}`;
      }
    }
  }
  out.commandExec = results;
} catch (e) {
  out.error = String(e);
  out.stderr = c.stderr.slice(-800);
} finally {
  await c.close();
}
console.log(JSON.stringify(out, null, 2));
