import { isPlainObject } from "@talktalk/protocol";

import type { CodexLaunch, LaunchContext } from "./launch.ts";

export type InspectCodex = (command: CodexLaunch) => Promise<{ exitCode: number; stdout: string }>;
export async function executableVersion(context: LaunchContext, inspect: InspectCodex): Promise<string | undefined> {
  if (
    !context.profile.validated ||
    !context.profile.agentRealPath.startsWith("/") ||
    context.profile.laneId !== context.identity.laneId ||
    context.profile.connEpoch !== context.identity.connEpoch ||
    !context.env["HOME"]?.startsWith("/") ||
    !context.env["TMPDIR"]?.startsWith("/") ||
    !context.env["PATH"] ||
    Object.hasOwn(context.env, "CODEX_HOME")
  )
    return undefined;
  try {
    const result = await inspect({
      executable: context.profile.agentRealPath,
      argv: ["--version"],
      cwd: context.cwd,
      env: { ...context.env },
    });
    return result.exitCode === 0 && result.stdout.length < 256
      ? /^codex-cli (\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?)\s*$/.exec(result.stdout)?.[1]
      : undefined;
  } catch {
    return undefined;
  }
}
/** The pinned server prefixes userAgent with the supplied client name, then its own CLI version. */
export function serverVersion(value: unknown): string | undefined {
  return isPlainObject(value) && typeof value["userAgent"] === "string"
    ? /^[a-zA-Z0-9_-]+\/(\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?)(?:\s|$)/.exec(value["userAgent"])?.[1]
    : undefined;
}
