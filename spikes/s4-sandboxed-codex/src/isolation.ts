// OD7 config isolation: build the `-c` overrides that keep the owner's Codex login but drop
// the owner's hooks, MCP servers, plugins and apps. MCP server names come from what the CLI
// reports (`codex mcp list --json`, names only); talktalk never reads ~/.codex files itself.
// `-c mcp_servers={}` does NOT work: -c values merge into the table (measured, REPORT §4).
import { CODEX_LINK } from "./env.ts";

export const STATIC_OVERRIDES = [
  "features.hooks=false", // lifecycle hooks (hooks.json + inline [hooks])
  "plugins._default.enabled=false", // plugins can bundle MCP servers, hooks, skills
  "features.apps=false", // connectors
  "features.memories=false", // no cross-session memory injection from the owner's history
  "notify=[]", // owner's notify command must not run from a lane
];

type McpEntry = { name: string; transport?: { type?: string } };
export function mcpServers(env: Record<string, string>): McpEntry[] {
  const r = Bun.spawnSync([CODEX_LINK, "mcp", "list", "--json"], { env, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`codex mcp list failed: ${r.stderr.toString().slice(0, 200)}`);
  return JSON.parse(r.stdout.toString()) as McpEntry[];
}

/** Measured on codex-cli 0.173.0: `mcp_servers.<n>.enabled=false` alone fails config validation
 *  ("invalid transport") for 5 of 13 stdio servers; replacing the stdio command with /usr/bin/false
 *  in the same inline table validates for all, and also neuters the entry if it were re-enabled.
 *  An inline `command` on a streamable_http server fails ("url is not supported for stdio"), and a bare
 *  `.enabled=false` on it fails as soon as any `permissions.*` key is also overridden, so http entries
 *  get a dummy loopback URL (port 9, discard) in the same inline table. */
export function isolationArgs(env: Record<string, string>): string[] {
  const servers = mcpServers(env);
  for (const s of servers) if (!/^[A-Za-z0-9_-]+$/.test(s.name)) throw new Error("MCP server name needs TOML quoting");
  const mcp = servers.map((s) =>
    s.transport?.type === "stdio" ? `mcp_servers.${s.name}={enabled=false, command="/usr/bin/false"}` : `mcp_servers.${s.name}={enabled=false, url="http://127.0.0.1:9/"}`,
  );
  return [...STATIC_OVERRIDES, ...mcp].flatMap((kv) => ["-c", kv]);
}

if (import.meta.main) {
  const env = { HOME: process.env.HOME!, PATH: "/usr/bin:/bin:/opt/homebrew/bin" };
  const count = (extra: string[]) => {
    const r = Bun.spawnSync([CODEX_LINK, "mcp", "list", "--json", ...extra], { env, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) return `error: ${r.stderr.toString().split("\n").slice(0, 3).join(" | ").replace(/mcp_servers\.[\w-]+/g, "mcp_servers.<name>")}`;
    const d = JSON.parse(r.stdout.toString()) as { enabled?: boolean }[];
    return `${d.length} configured, ${d.filter((s) => s.enabled).length} enabled`;
  };
  console.log("baseline:                 ", count([]));
  console.log("-c mcp_servers={}:        ", count(["-c", "mcp_servers={}"]));
  console.log("plugins._default off only:", count(["-c", "plugins._default.enabled=false"]));
  console.log("full isolation args:      ", count(isolationArgs(env)));
}
