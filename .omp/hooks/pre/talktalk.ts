// omp (oh-my-pi) adapter for the talktalk quality hooks (ADR 0003 §2.7). Thin wrapper around
// scripts/hooks/*. omp loads hook modules from <cwd>/.omp/hooks/pre/ only, so start omp at the
// repo root. omp caps extension handlers at 30 s; the stop check runs the fast subset only.
import path from "node:path";

import { blockedShellReason } from "../../../scripts/hooks/policy.ts";

// Structural subset of omp's ExtensionAPI (packages/coding-agent/src/extensibility).
interface ExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}
interface HookContext {
  readonly cwd: string;
}
interface ToolEvent {
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly isError?: boolean;
}
interface StopEvent {
  readonly stop_hook_active?: boolean;
}
interface ExtensionApi {
  on(event: "tool_call", handler: (event: ToolEvent, ctx: HookContext) => Promise<unknown>): void;
  on(event: "tool_result", handler: (event: ToolEvent, ctx: HookContext) => Promise<unknown>): void;
  on(event: "session_stop", handler: (event: StopEvent, ctx: HookContext) => Promise<unknown>): void;
  exec(command: string, args: string[], options: { cwd: string; timeout: number }): Promise<ExecResult>;
}

// `write` may report its path as `[path#TAG]` (hashline headers).
const unwrapPath = (value: string): string => value.replace(/^\[(.+?)(#[^\]]*)?\]$/, "$1");

export default function talktalkHooks(pi: ExtensionApi): void {
  pi.on("tool_call", async (event) => {
    if (event.toolName !== "bash") return undefined;
    const command = event.input["command"];
    const reason = blockedShellReason(typeof command === "string" ? command : "");
    return reason === undefined ? undefined : { block: true, reason };
  });

  pi.on("tool_result", async (event, ctx) => {
    if (event.isError === true || (event.toolName !== "edit" && event.toolName !== "write")) return undefined;
    const raw = event.input["paths"] ?? event.input["path"];
    const files = (Array.isArray(raw) ? raw : [raw])
      .filter((file): file is string => typeof file === "string")
      .map((file) => path.resolve(ctx.cwd, unwrapPath(file)));
    if (files.length > 0) {
      await pi.exec("bun", ["scripts/hooks/format.ts", "--agent=omp", ...files], { cwd: ctx.cwd, timeout: 25_000 });
    }
    return undefined;
  });

  pi.on("session_stop", async (event, ctx) => {
    if (event.stop_hook_active === true) return undefined;
    const result = await pi.exec("bun", ["scripts/hooks/stop.ts", "--agent=omp"], {
      cwd: ctx.cwd,
      timeout: 28_000,
    });
    if (result.code === 0) return undefined;
    // `continue` (not `decision: "block"`) so omp's 8-continuation cap prevents endless loops.
    return { continue: true, additionalContext: `${result.stdout}${result.stderr}`.slice(-4000) };
  });
}
