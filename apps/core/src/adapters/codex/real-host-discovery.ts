import { isPlainObject, type RpcId } from "@talktalk/protocol";

import { validId } from "./envelope.ts";

// Only predicates consumed by isolation.ts survive. Never keep names, URLs, paths, descriptions,
// commands, warnings/errors, tool schemas or extension fields from discovery payloads.
const count = (value: unknown) => (Array.isArray(value) ? value.length : -1);
const placeholder = (size: number) => (size < 0 ? null : size === 0 ? [] : [true]);

function entryEvidence(value: unknown, cwd: string) {
  if (!isPlainObject(value)) return { summary: { valid: false }, wire: null };
  const field = Object.hasOwn(value, "hooks") ? "hooks" : Object.hasOwn(value, "skills") ? "skills" : undefined;
  if (field) {
    const summary = {
      kind: field,
      cwdValid: typeof value["cwd"] === "string",
      cwdMatches: value["cwd"] === cwd,
      entries: count(value[field]),
      errors: count(value["errors"]),
      ...(field === "hooks" ? { warnings: count(value["warnings"]) } : {}),
    };
    return {
      summary,
      wire: {
        cwd: summary.cwdMatches ? cwd : summary.cwdValid ? "contract_other_cwd" : null,
        [field]: placeholder(summary.entries),
        errors: placeholder(summary.errors),
        ...(field === "hooks" ? { warnings: placeholder(summary.warnings ?? -1) } : {}),
      },
    };
  }
  const runtime = value["runtimeStatus"];
  const summary = {
    kind: "mcp",
    tools: isPlainObject(value["tools"]) ? Object.keys(value["tools"]).length : -1,
    serverInfoNull: value["serverInfo"] === null,
    toolsErrorAbsent: value["toolsError"] == null,
    runtimeSafe:
      runtime == null ||
      (typeof runtime === "string" && ["notStarted", "failed", "cancelled", "disabled"].includes(runtime)),
    pluginAbsent: value["pluginId"] == null,
    resources: value["resources"] === undefined ? -2 : count(value["resources"]),
    resourceTemplates: value["resourceTemplates"] === undefined ? -2 : count(value["resourceTemplates"]),
  };
  return {
    summary,
    wire: {
      tools: summary.tools < 0 ? null : summary.tools === 0 ? {} : { present: true },
      serverInfo: summary.serverInfoNull ? null : true,
      toolsError: summary.toolsErrorAbsent ? null : true,
      runtimeStatus: summary.runtimeSafe ? null : "connected",
      pluginId: summary.pluginAbsent ? null : true,
      ...(summary.resources === -2 ? {} : { resources: placeholder(summary.resources) }),
      ...(summary.resourceTemplates === -2 ? {} : { resourceTemplates: placeholder(summary.resourceTemplates) }),
    },
  };
}

/** Journal only counts/flags. A bounded one-shot cache supplies predicate-equivalent live replies.
 * Opaque pagination cursors stay in memory; missing/evicted/restored evidence fails closed.
 * These summaries deliberately cannot be used as recorded native replay fixtures. */
export class ContractDiscovery {
  readonly #pages = new Set<RpcId>();
  readonly #pending = new Map<number, { journal: string; wire: string }>();
  #next = 0;
  readonly #cwd: string;
  constructor(cwd: string) {
    this.#cwd = cwd;
  }
  // Only a client MCP request can authorize a cursor, including on an empty page.
  expectPage(id: RpcId): void {
    if (this.#pages.size < 64) this.#pages.add(id);
  }
  project(frame: Record<string, unknown>): Record<string, unknown> {
    const result = frame["result"];
    if (!isPlainObject(result) || !Object.hasOwn(result, "data")) return frame;
    if (!validId(frame["id"]) || Object.hasOwn(frame, "method") || Object.hasOwn(frame, "error"))
      return { contractGap: "malformed_discovery_frame" };
    const data = result["data"];
    const entries = Array.isArray(data) ? data.map((entry) => entryEvidence(entry, this.#cwd)) : undefined;
    const paged = this.#pages.delete(frame["id"]);
    const cursor = paged ? result["nextCursor"] : undefined;
    const ref = ++this.#next;
    const projected = {
      id: frame["id"],
      result: {
        contractDiscovery: {
          ref,
          valid: entries !== undefined,
          entries: entries?.map((entry) => entry.summary) ?? [],
          ...(paged
            ? {
                cursorNull: cursor === null,
                cursorString: typeof cursor === "string",
                cursorEmpty: cursor === "",
              }
            : {}),
        },
      },
    };
    const wire = {
      id: frame["id"],
      result: {
        data: entries?.map((entry) => entry.wire) ?? null,
        // Missing or malformed MCP cursors stay absent and fail the isolation page check.
        ...(cursor === null || typeof cursor === "string" ? { nextCursor: cursor } : {}),
      },
    };
    // Do not evict evidence that may already be waiting on durable C7 persistence.
    if (this.#pending.size < 64)
      this.#pending.set(ref, { journal: JSON.stringify(projected), wire: JSON.stringify(wire) });
    return projected;
  }
  deliver(text: string): string {
    const frame: unknown = JSON.parse(text);
    if (!isPlainObject(frame) || !isPlainObject(frame["result"])) return text;
    const summary = frame["result"]["contractDiscovery"];
    if (!isPlainObject(summary)) return text;
    const ref = summary["ref"];
    const entry = typeof ref === "number" ? this.#pending.get(ref) : undefined;
    if (typeof ref === "number" && entry?.journal === text) {
      this.#pending.delete(ref);
      return entry.wire;
    }
    return JSON.stringify({
      id: frame["id"],
      error: { code: -32603, message: "contract_discovery_evidence_unavailable" },
    });
  }
}
