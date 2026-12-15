// Test entry of a lane host process: the production composition (host/run.ts) with an unsandboxed
// launcher for stdio fake agents, so the lane-host suites run on Linux CI too. Production never
// imports this file; its entry (host/entry.ts) always launches under the lane profile.
import { systemPorts } from "../../kernel/ports.ts";
import { spawnAgent } from "../host/agent.ts";
import { parseEnvelope } from "../host/envelope.ts";
import { NO_FORWARD_HOOKS } from "../host/forward-hooks.ts";
import { lineRedactor } from "../host/redact.ts";
import { runLaneHost } from "../host/run.ts";

/** Path of this entrypoint, for the test's `startLane({hostArgv})`. */
export const HOST_ENTRY = import.meta.path;

/** Test lanes may name a tt socket in `launch.tt`. */
function ttOf(launch: Readonly<Record<string, unknown>>) {
  const tt = launch["tt"];
  if (typeof tt !== "object" || tt === null) return {};
  const socketPath: unknown = Reflect.get(tt, "socketPath");
  const worktree: unknown = Reflect.get(tt, "worktree");
  return typeof socketPath === "string" && typeof worktree === "string" ? { tt: { socketPath, worktree } } : {};
}

async function main(): Promise<void> {
  const envelope = parseEnvelope(await Bun.stdin.text());
  if (envelope === undefined) process.exit(64);
  const fault = envelope.launch["forwardFault"];
  if (fault !== undefined && fault !== "before" && fault !== "after") process.exit(64);
  const forwardHooks = {
    ...NO_FORWARD_HOOKS,
    ...(fault === "before" ? { beforeForward: () => process.abort() } : {}),
    ...(fault === "after" ? { afterForward: () => process.abort() } : {}),
  };
  const ports = systemPorts();
  const running = await runLaneHost({
    envelope,
    ...(fault === undefined ? {} : { forwardHooks }),
    launcher: { launch: () => spawnAgent({ ...envelope.agent, env: { ...envelope.agent.env, ...envelope.secrets } }) },
    redact: lineRedactor(envelope.secrets),
    clock: ports.clock,
    scheduler: ports.scheduler,
    hostPid: process.pid,
    ...ttOf(envelope.launch),
  });
  process.on("SIGTERM", () => void running.stop("shutdown"));
}

if (import.meta.main) await main();
