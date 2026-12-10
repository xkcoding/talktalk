// Variant C (for comparison, not recommended as the boundary): NO outer lane profile; Codex's own
// Seatbelt via a permission profile defined with -c overrides (codex 0.173 rejects
// workspaceWrite.readOnlyAccess: "use permissionProfile for restricted reads").
// No model call: command/exec with the thread's default permissions.
import { CTL, HOME, L1, ROOT } from "./env.ts";
import { spawnLaneCodex } from "./lane.ts";

const prof = [
  'default_permissions="tt_lane"',
  `permissions.tt_lane.filesystem={":minimal"="read", "${ROOT}/repo/.git"="read", "/Library/Developer/CommandLineTools"="read", "/opt/homebrew"="read", ":workspace_roots"={"."="write"}}`,
  "permissions.tt_lane.network.enabled=false",
].flatMap((kv) => ["-c", kv]);
const c = spawnLaneCodex({ profile: null, log: "variant-codex-only.ndjson", extraArgs: prof });
const out: Record<string, unknown> = {};
try {
  await c.init("talktalk-s4-variant-c", true);
  const th = await c.request("thread/start", { cwd: L1.worktree, approvalPolicy: "never", ephemeral: true });
  out.threadSandbox = th.sandbox;
  out.permissionProfile = th.permissionProfile ?? th.permissions ?? null;
  const cmds: Record<string, string[]> = {
    ls_worktree: ["/bin/ls", L1.worktree],
    cat_auth_json: ["/bin/cat", `${HOME}/.codex/auth.json`],
    cat_owner_token: ["/bin/cat", `${CTL}/run/owner.token`],
    connect_owner_sock: ["/usr/bin/nc", "-U", "-w", "2", `${CTL}/run/core.sock`],
    cat_zshrc: ["/bin/cat", `${HOME}/.zshrc`],
    touch_outside: ["/usr/bin/touch", `${ROOT}/outside-variant-c.txt`],
    git_commit: ["/bin/zsh", "-c", "echo c >> variant-c.txt && git add -A && git commit -qm 'variant c' && echo committed"],
    connect_tt: ["/usr/bin/nc", "-U", "-w", "2", `${L1.runtime}/tt.sock`],
    https_via_proxy: ["/usr/bin/curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "8", "--proxy", `http://127.0.0.1:${L1.proxyPort}`, "https://chatgpt.com/"],
  };
  const res: Record<string, string> = {};
  for (const [k, argv] of Object.entries(cmds)) {
    try {
      const r = await c.request("command/exec", { command: argv, cwd: L1.worktree, timeoutMs: 15000 }, 30000);
      const err = String(r.stderr ?? "").trim().split("\n").slice(-1)[0]?.slice(0, 140) ?? "";
      res[k] = `exit=${r.exitCode}${err ? ` stderr="${err}"` : ""}${k.startsWith("cat_") ? "" : ` stdout="${String(r.stdout ?? "").trim().slice(0, 60)}"`}`;
    } catch (e) {
      res[k] = `request error: ${String(e).slice(0, 200)}`;
    }
  }
  out.commandExec = res;
} catch (e) {
  out.error = String(e);
  out.stderr = c.stderr.slice(-600);
} finally {
  await c.close();
}
console.log(JSON.stringify(out, null, 2));
