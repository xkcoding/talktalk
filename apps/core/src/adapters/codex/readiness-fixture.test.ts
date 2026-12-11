import type { SessionIdentity } from "../contract.ts";
import { initializeReadiness } from "./driver-readiness.ts";
import { CodexDriver } from "./driver.ts";
import type { LaunchContext } from "./launch.ts";

/** Fake process inspection through the production driver's minting path, never a readiness literal. */
export async function readinessFixture(
  identity: SessionIdentity,
  cwd = "/lane",
  approvalPolicy: unknown = "on-request",
  version = "0.173.0",
  initialized = true,
  context?: LaunchContext,
) {
  const probe = {
    context: context ?? {
      identity,
      cwd,
      profile: {
        validated: true,
        laneId: identity.laneId,
        connEpoch: identity.connEpoch,
        agentRealPath: "/approved/codex",
      },
      env: { HOME: "/owner", PATH: "/usr/bin", TMPDIR: "/lane/tmp" },
    },
    mandate: { cwd, approvalPolicy },
    installed: true,
    loggedIn: true,
    inspect: async () => ({ exitCode: 0, stdout: `codex-cli ${version}` }),
  };
  const driver = new CodexDriver({
    probe: async () => probe,
    bind: async () => {
      throw new Error("fixture_no_launch");
    },
  });
  const checked = await driver.verify({
    instanceId: identity.instanceId,
    driver: "codex",
    executablePath: probe.context.profile.agentRealPath,
  });
  if (!checked.ok) throw new Error("fixture_readiness_failed");
  if (initialized && checked.value.status === "ready") initializeReadiness(checked.value, version);
  return checked.value;
}
