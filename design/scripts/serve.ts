#!/usr/bin/env bun
/** Static preview server for design/. Usage: bun scripts/serve.ts [--port 4173] */
import { join, dirname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const portArg = process.argv.indexOf("--port");
const port = Number(portArg > 0 ? process.argv[portArg + 1] : process.env.PORT ?? 4173);

const server = Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(req) {
    let path = decodeURIComponent(new URL(req.url).pathname);
    if (path.endsWith("/")) path += "index.html";
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT) || file.includes("node_modules")) return new Response("Forbidden", { status: 403 });
    const f = Bun.file(file);
    if (!(await f.exists())) return new Response("Not found", { status: 404 });
    return new Response(f, { headers: { "cache-control": "no-store" } });
  },
});

console.log(`design preview: http://127.0.0.1:${server.port}/screens/approval-card/?state=pending&controls=1`);
console.log(`components:     http://127.0.0.1:${server.port}/system/components.html`);
