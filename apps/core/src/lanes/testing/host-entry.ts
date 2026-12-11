// Test entry of a lane host process: the production composition (host/run.ts) with an unsandboxed
// launcher for stdio fake agents, so the lane-host suites run on Linux CI too. Production never
// imports this file; its entry (host/entry.ts) always launches under the lane profile.
import { systemPorts } from "../../kernel/ports.ts";
import { spawnAgent } from "../host/agent.ts";
import { parseEnvelope } from "../host/envelope.ts";
import { lineRedactor } from "../host/redact.ts";
import { runLaneHost } from "../host/run.ts";

/** Path of this entrypoint, for the test's `startLane({hostArgv})`. */
export const HOST_ENTRY = import.meta.path;

async function main(): Promise<void> {
  const envelope = parseEnvelope(await Bun.stdin.text());
  if (envelope === undefined) process.exit(64);
  const ports = systemPorts();
  const running = await runLaneHost({
    envelope,
    launcher: { launch: () => spawnAgent({ ...envelope.agent, env: { ...envelope.agent.env, ...envelope.secrets } }) },
    redact: lineRedactor(envelope.secrets),
    clock: ports.clock,
    scheduler: ports.scheduler,
    hostPid: process.pid,
  });
  process.on("SIGTERM", () => void running.stop("shutdown"));
}

if (import.meta.main) await main();
