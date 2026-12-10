// Replaces the owner's MCP server names (from `codex mcp list --json`) in evidence files with
// <mcp-N>, and drops the raw no-isolation wire log (it lists the owner's hook commands).
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mcpServers } from "../src/isolation.ts";

const dir = new URL("../evidence/", import.meta.url).pathname;
const names = mcpServers({ HOME: process.env.HOME!, PATH: "/usr/bin:/bin:/opt/homebrew/bin" })
  .map((s) => s.name)
  .sort((a, b) => b.length - a.length);
rmSync(`${dir}/isolation-baseline.ndjson`, { force: true });
for (const f of readdirSync(dir)) {
  const p = `${dir}/${f}`;
  let s = readFileSync(p, "utf8");
  const before = s;
  names.forEach((n, i) => {
    s = s.replace(new RegExp(`(["./\\s=])${n.replace(/[-]/g, "\\-")}(?=["./\\s=}])`, "g"), `$1<mcp-${i}>`);
  });
  // hook commands/paths listed by hooks/list are the owner's config: keep only counts
  s = s.replace(/"command":"[^"]*\/\.(claude|codex)\/hooks[^"]*"/g, '"command":"<owner hook>"');
  s = s.replace(/"email":"[^"]*"/g, '"email":"<redacted>"'); // account/read
  if (s !== before) writeFileSync(p, s);
}
console.log(`sanitized ${readdirSync(dir).length} files, ${names.length} names`);
