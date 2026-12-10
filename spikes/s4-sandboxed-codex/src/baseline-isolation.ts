// (config/read is deliberately not called: its response would carry the owner's config values.)
// OD7 check without starting a thread (so no owner hook runs and no MCP server spawns):
// hooks/list and mcpServerStatus/list in the sandboxed app-server, with and without the -c overrides.
import { L1, ROOT } from "./env.ts";
import { spawnLaneCodex } from "./lane.ts";

for (const noIsolation of [true, false]) {
  const c = spawnLaneCodex({ profile: `${ROOT}/profiles/L1.sb`, log: `isolation-${noIsolation ? "baseline" : "overrides"}.ndjson`, noIsolation });
  await c.init("talktalk-s4-isolation");
  // cwd of the real talktalk repo has a project .codex/hooks.json; the mock worktree has none
  const hooks = await c.request("hooks/list", { cwds: [L1.worktree] });
  const mcp = await c.request("mcpServerStatus/list", { detail: "toolsAndAuthOnly" });
  console.log(JSON.stringify({
    variant: noIsolation ? "no -c overrides" : "OD7 -c overrides",
    hooksListed: hooks.data.reduce((n: number, e: any) => n + e.hooks.length, 0),
    hookEvents: [...new Set(hooks.data.flatMap((e: any) => e.hooks.map((h: any) => h.eventName ?? h.event ?? "?")))],
    mcpEntries: mcp.data.length,
  }));
  await c.close();
}
