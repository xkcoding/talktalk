import { isPlainObject } from "@talktalk/protocol";

import { refuse, type OpResult } from "../contract.ts";
import type { ClientRequest } from "./generated/ClientRequest.ts";
import type { Account } from "./generated/v2/Account.ts";

type Method = "account/read" | "hooks/list" | "mcpServerStatus/list" | "skills/list";
interface IsolationRpc {
  request<M extends Method>(
    method: M,
    params: Extract<ClientRequest, { method: M }>["params"],
  ): Promise<OpResult<unknown>>;
}

/** Nonsecret evidence only; raw account, hook, MCP and exception payloads are never retained. */
interface IsolationEvidence {
  readonly hookEntries: number;
  readonly mcpEntries: number;
  readonly pages: number;
}

export async function accountReady(rpc: IsolationRpc): Promise<OpResult<true>> {
  try {
    const response = await rpc.request("account/read", { refreshToken: false });
    if (!response.ok || !isPlainObject(response.value)) return refuse("not_ready", "account_query_failed");
    const account = response.value["account"];
    const accountTypes: readonly Account["type"][] = ["chatgpt", "apiKey", "amazonBedrock", "gcp"];
    if (!isPlainObject(account) || !accountTypes.some((type) => type === account["type"])) {
      return refuse("not_ready", "not_logged_in");
    }
    return { ok: true, value: true };
  } catch {
    return refuse("not_ready", "account_query_failed");
  }
}

/** Startup and invalidation require identical, cwd-scoped positive empty evidence. */
export async function checkSkills(rpc: IsolationRpc, cwd: string): Promise<OpResult<true>> {
  try {
    const result = await rpc.request("skills/list", { cwds: [cwd], forceReload: true });
    const data = result.ok && isPlainObject(result.value) ? result.value["data"] : undefined;
    const scoped = Array.isArray(data) ? data.filter((entry) => isPlainObject(entry) && entry["cwd"] === cwd) : [];
    if (
      scoped.length === 1 &&
      isPlainObject(scoped[0]) &&
      Array.isArray(scoped[0]["skills"]) &&
      scoped[0]["skills"].length === 0 &&
      Array.isArray(scoped[0]["errors"]) &&
      scoped[0]["errors"].length === 0
    )
      return { ok: true, value: true };
  } catch {
    // Missing evidence is never treated as an empty skill set.
  }
  return refuse("not_ready", "skills_isolation_failed");
}

/** Call before thread creation and again for the started/resumed thread, before any turn. */
export async function checkIsolation(
  rpc: IsolationRpc,
  cwd: string,
  threadId?: string,
): Promise<OpResult<IsolationEvidence>> {
  try {
    const hooks = await rpc.request("hooks/list", threadId === undefined ? { cwds: [cwd] } : { threadId });
    if (!hooks.ok || !isPlainObject(hooks.value) || !Array.isArray(hooks.value["data"]))
      return refuse("not_ready", "hooks_query_failed");
    const entries: unknown[] = hooks.value["data"];
    if (!entries.some((entry) => isPlainObject(entry) && entry["cwd"] === cwd))
      return refuse("not_ready", "hooks_cwd_evidence_missing");
    for (const entry of entries) {
      if (
        !isPlainObject(entry) ||
        typeof entry["cwd"] !== "string" ||
        !Array.isArray(entry["hooks"]) ||
        entry["hooks"].length !== 0 ||
        !Array.isArray(entry["errors"]) ||
        entry["errors"].length !== 0 ||
        !Array.isArray(entry["warnings"]) ||
        entry["warnings"].length !== 0
      ) {
        return refuse("not_ready", "hooks_isolation_failed");
      }
    }
    const skills = await checkSkills(rpc, cwd);
    if (!skills.ok) return skills;
    let cursor: string | null = null;
    const seen = new Set<string>();
    let mcpEntries = 0;
    for (let pages = 1; pages <= 1024; pages += 1) {
      const response: OpResult<unknown> = await rpc.request("mcpServerStatus/list", {
        cursor,
        limit: 100,
        ...(threadId === undefined ? {} : { threadId }),
      });
      if (!response.ok || !isPlainObject(response.value) || !Array.isArray(response.value["data"]))
        return refuse("not_ready", "mcp_query_failed");
      const servers: unknown[] = response.value["data"];
      for (const server of servers) {
        if (
          !isPlainObject(server) ||
          !isPlainObject(server["tools"]) ||
          Object.keys(server["tools"]).length !== 0 ||
          server["serverInfo"] !== null ||
          server["toolsError"] != null ||
          (server["runtimeStatus"] != null &&
            (typeof server["runtimeStatus"] !== "string" ||
              !["notStarted", "failed", "cancelled", "disabled"].includes(server["runtimeStatus"]))) ||
          server["pluginId"] != null ||
          (server["resources"] !== undefined &&
            (!Array.isArray(server["resources"]) || server["resources"].length !== 0)) ||
          (server["resourceTemplates"] !== undefined &&
            (!Array.isArray(server["resourceTemplates"]) || server["resourceTemplates"].length !== 0))
        ) {
          return refuse("not_ready", "mcp_isolation_failed");
        }
        mcpEntries += 1;
      }
      const next: unknown = response.value["nextCursor"];
      if (next === null) return { ok: true, value: { hookEntries: entries.length, mcpEntries, pages } };
      if (typeof next !== "string" || next.length === 0 || seen.has(next))
        return refuse("not_ready", "mcp_pagination_invalid");
      seen.add(next);
      cursor = next;
    }
    return refuse("not_ready", "mcp_page_limit");
  } catch {
    return refuse("not_ready", "isolation_query_failed");
  }
}
