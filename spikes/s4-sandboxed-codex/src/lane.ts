// Spawn helper: what the lane host does. `sandbox-exec -f <profile> codex app-server <isolation -c args>`
// with an explicit environment (nothing inherited) and the worktree as cwd.
import { CODEX_LINK, CTL, EVIDENCE, HOME, L1, L2, ROOT, codexBin, type Lane } from "./env.ts";
import { Codex, type Msg, type ServerRequestHandler } from "./codex-client.ts";
import { isolationArgs } from "./isolation.ts";
import { laneEnv } from "./profile.ts";

export type SpawnOpts = { lane?: Lane; profile?: string | null; log: string; onServerRequest?: ServerRequestHandler; extraArgs?: string[]; noIsolation?: boolean };

export function spawnLaneCodex(o: SpawnOpts): Codex {
  const L = o.lane ?? L1;
  const env = laneEnv(L);
  const iso = o.noIsolation ? [] : isolationArgs({ HOME, PATH: env.PATH! });
  const codex = codexBin(); // real path, so the profile's process-path rule matches
  const argv = o.profile ? ["/usr/bin/sandbox-exec", "-f", o.profile, codex, "app-server", ...iso, ...(o.extraArgs ?? [])] : [codex, "app-server", ...iso, ...(o.extraArgs ?? [])];
  return new Codex(argv, { cwd: L.worktree, env, log: `${EVIDENCE}/${o.log}`, onServerRequest: o.onServerRequest ?? denyAll });
}

export const denyAll: ServerRequestHandler = async (m: Msg) => {
  if (m.method === "item/commandExecution/requestApproval" || m.method === "item/fileChange/requestApproval") return { decision: "decline" };
  if (m.method === "item/permissions/requestApproval") return { permissions: {} };
  if (m.method === "mcpServer/elicitation/request") return { action: "decline", content: null };
  throw new Error(`unsupported server request ${m.method}`);
};

export const probeArgs = (L: Lane, outsidePid: number) => {
  const other = L === L1 ? L2 : L1;
  return [`${L.tmp}/probe.sh`, CTL, L.runtime, other.runtime, other.worktree, String(L.proxyPort), String(outsidePid)];
};

export { CODEX_LINK, ROOT };
