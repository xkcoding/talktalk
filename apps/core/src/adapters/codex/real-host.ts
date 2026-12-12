import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { systemPorts } from "../../kernel/ports.ts";
import { laneEnv } from "../../lanes/host/env.ts";
import { CODEX_HOSTS, startLaneProxy, type LaneProxy } from "../../lanes/proxy/proxy.ts";
import { startStore } from "../../store/recovery.ts";
import { Registry } from "../../store/registry.ts";
import type { Store } from "../../store/store.ts";
import type { ContractHost } from "./contract-host.ts";
import { isolationArguments, type CodexLaunch } from "./launch.ts";
import { contractConnection } from "./real-host-connection.ts";
import {
  CONTRACT_IDENTITY,
  CONTRACT_PORT,
  contractLayout,
  prepareContractLayout,
  readContractTarget,
} from "./real-host-layout.ts";
import { collectInventory, containedLauncher, startContractLane } from "./real-host-process.ts";
import { contractRedaction } from "./real-host-redaction.ts";
import { registerContractStore } from "./real-host-store.ts";
import { verifyRunPlan } from "./run-plan.ts";
import { digest } from "./schema.ts";

/** Import is inert. Factory invocation is native-run-only, after owner review of RUN-PLAN.md. */
export async function createContractHost(approvalId: string): Promise<ContractHost> {
  if (
    process.env["TT_REAL_AGENTS"] !== "1" ||
    process.env["TT_CODEX_CONTRACT_APPROVAL"] !== approvalId ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(approvalId) ||
    process.env["CI"] ||
    process.env["GITHUB_ACTIONS"]
  )
    throw new Error("contract_host_not_authorized");
  verifyRunPlan();
  const root = fs.realpathSync(path.resolve(import.meta.dir, "../../../../.."));
  const manifest: { binarySha256: string; version: string; source: { realpath: string } } = JSON.parse(
    fs.readFileSync(path.join(import.meta.dir, "generator-manifest.json"), "utf8"),
  );
  const executable = fs.realpathSync("/opt/homebrew/bin/codex");
  if (executable !== manifest.source.realpath || digest(fs.readFileSync(executable)) !== manifest.binarySha256)
    throw new Error("contract_installed_binary_changed");
  const layout = contractLayout(root, os.homedir(), executable);
  // Rendering must match the exact profile the owner reviewed, before fixtures/proxy/process effects.
  const approvedProfile = fs.readFileSync(path.join(import.meta.dir, "REAL-PROFILE.sb"), "utf8");
  if (approvedProfile !== layout.profileText) throw new Error("contract_reviewed_profile_changed");
  prepareContractLayout(layout);
  if (
    fs.existsSync(path.join(layout.profile.controlDir, "core.db")) ||
    fs.existsSync(path.join(layout.profile.controlDir, "journal.ndjson"))
  )
    throw new Error("contract_state_not_fresh");
  const ports = systemPorts();
  const credential = Buffer.from(ports.random.bytes(24)).toString("hex");
  const redaction = contractRedaction([credential], layout.plan.cwd);
  const registry = new Registry();
  registerContractStore(registry);
  registry.registerPersistFilter(redaction.contains);
  let store: Store | undefined,
    proxy: LaneProxy | undefined,
    active: Awaited<ReturnType<typeof startContractLane>> | undefined;
  let closed = false,
    expectedEpoch = 1;
  let launchArguments: string | undefined;
  const env = laneEnv({
    home: layout.profile.ownerHome,
    user: os.userInfo().username,
    developerDir: layout.profile.developerDir,
    laneTmp: layout.profile.laneTmp,
    gitConfig: layout.profile.gitConfig,
    proxyPort: CONTRACT_PORT,
    proxyCredential: credential,
    ttSocket: path.join(layout.profile.laneRuntimeDir, "tt.sock"),
    taskId: CONTRACT_IDENTITY.taskId,
    attemptId: CONTRACT_IDENTITY.attemptId,
    generation: 1,
    secrets: {},
  });
  const verify = () => {
    if (
      closed ||
      fs.realpathSync("/opt/homebrew/bin/codex") !== executable ||
      digest(fs.readFileSync(executable)) !== manifest.binarySha256
    )
      throw new Error("contract_identity_changed");
  };
  const validateCommand = (command: CodexLaunch) => {
    verify();
    if (
      command.executable !== executable ||
      command.cwd !== layout.plan.cwd ||
      JSON.stringify(command.env) !== JSON.stringify(env)
    )
      throw new Error("contract_launch_scope_changed");
  };
  const network = () =>
    (proxy ??= startLaneProxy({ allow: CODEX_HOSTS, port: CONTRACT_PORT, credential, log: () => undefined }));
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      closed = true;
      try {
        await active?.stop();
      } finally {
        proxy?.stop();
        store?.close();
      }
    })());
  return {
    kind: "real",
    approvalId,
    plan: layout.plan,
    context: {
      identity: CONTRACT_IDENTITY,
      cwd: layout.plan.cwd,
      env,
      profile: { validated: true, laneId: CONTRACT_IDENTITY.laneId, connEpoch: 1, agentRealPath: executable },
    },
    inspect: async () => {
      verify();
      // Native preflight belongs to launch; metadata alone never establishes contract success.
      containedLauncher(layout, { executable, argv: ["--version"], cwd: layout.plan.cwd, env });
      return {
        version: manifest.version,
        binarySha256: manifest.binarySha256,
        profileSha256: layout.profileSha256,
        validatedProfile: true,
      };
    },
    inspectInventory: async (command) => {
      validateCommand(command);
      const args = JSON.stringify(command.argv);
      if (args !== '["--version"]' && args !== '["mcp","list","--json"]')
        throw new Error("contract_inventory_command_refused");
      network();
      const result = await collectInventory(containedLauncher(layout, command), ports);
      if (args === '["mcp","list","--json"]' && result.exitCode === 0) {
        const inventory: unknown = JSON.parse(result.stdout);
        const recipe = isolationArguments(inventory);
        if (!recipe.ok) throw new Error("contract_inventory_recipe_invalid");
        launchArguments = JSON.stringify(["app-server", ...recipe.value]);
      }
      return result;
    },
    open: async (command, epoch) => {
      validateCommand(command);
      if (epoch !== expectedEpoch || JSON.stringify(command.argv) !== launchArguments)
        throw new Error("contract_launch_epoch_refused");
      if (active !== undefined) await active.stop();
      network();
      store ??= await startStore({ path: path.join(layout.profile.controlDir, "core.db"), registry, ports });
      active = await startContractLane(layout, containedLauncher(layout, command), ports, redaction, epoch);
      expectedEpoch += 1;
      return contractConnection({
        identity: { ...CONTRACT_IDENTITY, connEpoch: epoch },
        ports,
        host: active.host,
        channel: active.channel,
        store,
        redact: redaction,
        agentRealPath: executable,
        profileSha256: layout.profileSha256,
        stop: active.stop,
      });
    },
    fileDigest: async (target) => digest(readContractTarget(layout, target)),
    fileEquals: async (target, expected) =>
      Buffer.from(readContractTarget(layout, target)).toString("utf8") === expected,
    close,
  };
}
