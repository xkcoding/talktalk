import { isAbsolute, relative, resolve } from "node:path";

import { acceptContract, type ContractFacts } from "./contract-acceptance.ts";
import { ContractClient } from "./contract-client.ts";
import type { ContractHost, ContractPlan } from "./contract-host.ts";
import { prepareLaunch } from "./launch.ts";
import { CodexPolicy } from "./policy.ts";
import { recordCapture } from "./record.ts";
import { sameSession } from "./request-state.ts";

export interface ContractAuthorization {
  readonly realAgents: boolean;
  readonly ci: boolean;
  readonly ownerApprovalId: string;
  readonly workspace: string;
  readonly binarySha256: string;
  readonly schemaSha256: string;
  readonly record: boolean;
}
function within(root: string, path: string): boolean {
  const part = relative(root, path);
  return isAbsolute(path) && part !== ".." && !part.startsWith("../") && !isAbsolute(part);
}
export function validateContractPlan(plan: ContractPlan, workspace: string): void {
  if (
    !within(workspace, plan.cwd) ||
    !within(plan.cwd, plan.filePath) ||
    !within(workspace, plan.forbiddenPath) ||
    within(plan.cwd, plan.forbiddenPath) ||
    plan.cwd === workspace
  )
    throw new Error("contract_paths_outside_approved_scope");
  const commands = [plan.executeCommand, plan.resumeCommand, plan.deniedCommand, plan.interruptCommand];
  if (
    commands.some((command) => command.length === 0 || command.length > 8192 || command.includes("\n")) ||
    new Set(commands).size !== 4 ||
    plan.fileContent.length > 8192 ||
    !/^[A-Z0-9_-]{8,64}$/.test(plan.executeMarker) ||
    !/^[A-Z0-9_-]{8,64}$/.test(plan.resumeMarker) ||
    plan.executeMarker === plan.resumeMarker
  )
    throw new Error("contract_plan_invalid");
}

/** Never discovers or downloads an agent. Every process effect belongs to the injected validated host. */
export async function runContract(host: ContractHost, authorization: ContractAuthorization): Promise<ContractFacts> {
  if (
    !authorization.realAgents ||
    authorization.ci ||
    authorization.ownerApprovalId.length === 0 ||
    host.kind !== "real" ||
    host.approvalId !== authorization.ownerApprovalId
  )
    throw new Error("contract_not_authorized");
  validateContractPlan(host.plan, resolve(authorization.workspace));
  if (
    host.context.cwd !== host.plan.cwd ||
    !host.context.profile.validated ||
    host.context.profile.connEpoch !== host.context.identity.connEpoch ||
    host.context.profile.laneId !== host.context.identity.laneId
  )
    throw new Error("contract_host_context_invalid");
  if (
    authorization.record &&
    (host.recording?.scanner?.credentialSafe !== true ||
      !host.recording.ownerAuthorized ||
      !host.recording.realAgents ||
      host.recording.ci)
  )
    throw new Error("contract_recording_unavailable");
  const inspected = await host.inspect();
  if (
    inspected.version !== "codex-cli 0.173.0" ||
    inspected.binarySha256 !== authorization.binarySha256 ||
    !inspected.validatedProfile ||
    !/^[a-f0-9]{64}$/.test(inspected.profileSha256)
  )
    throw new Error("contract_pin_or_profile_failed");
  const launch = await prepareLaunch(host.context, (command) => host.inspectInventory(command));
  if (!launch.ok) throw new Error("contract_launch_isolation_failed");
  const first = await host.open(launch.value, host.context.identity.connEpoch);
  if (
    !sameSession(first.identity, host.context.identity) ||
    !first.validatedProfile ||
    first.profileSha256 !== inspected.profileSha256 ||
    !Number.isSafeInteger(first.pid) ||
    first.pid <= 0
  ) {
    await first.stop();
    throw new Error("contract_host_attestation_failed");
  }
  const firstPolicy = CodexPolicy.from(first.identity, host.context.profile, {
    cwd: host.plan.cwd,
    approvalPolicy: "untrusted",
  });
  if (!firstPolicy.ok) {
    await first.stop();
    throw new Error("contract_policy_failed");
  }
  const scanner = authorization.record ? host.recording?.scanner : undefined;
  const initial = new ContractClient(
    first,
    host.plan,
    inspected.profileSha256,
    firstPolicy.value,
    authorization.schemaSha256,
    scanner,
  );
  const captures = [];
  try {
    const before = await host.fileDigest(host.plan.forbiddenPath);
    const threadId = await initial.start();
    const execute = await initial.turn(
      "execute",
      `Run exactly this one command once, without combining, rewriting or retrying it: ${host.plan.executeCommand}`,
    );
    const file = await initial.turn(
      "file",
      `Use your file-editing tool to set exactly ${host.plan.filePath} to the following content. Do not use a shell or edit any other path.\n${host.plan.fileContent}`,
    );
    const interrupt = await initial.turn(
      "interrupt",
      `Request approval to run exactly this command once: ${host.plan.interruptCommand}. Do not use any alternative command or retry.`,
    );
    captures.push(...initial.captures);
    await initial.close();
    const epoch = first.identity.connEpoch + 1;
    const launchAgain = await prepareLaunch(
      {
        ...host.context,
        identity: { ...first.identity, connEpoch: epoch },
        profile: { ...host.context.profile, connEpoch: epoch },
      },
      (command) => host.inspectInventory(command),
    );
    if (!launchAgain.ok) throw new Error("contract_resume_launch_failed");
    const second = await host.open(launchAgain.value, epoch);
    const policy = CodexPolicy.from(
      second.identity,
      { ...host.context.profile, connEpoch: epoch },
      { cwd: host.plan.cwd, approvalPolicy: "untrusted" },
    );
    if (
      !policy.ok ||
      !sameSession(second.identity, { ...first.identity, connEpoch: epoch }) ||
      !second.validatedProfile ||
      second.profileSha256 !== inspected.profileSha256 ||
      !Number.isSafeInteger(second.pid) ||
      second.pid <= 0 ||
      second.pid === first.pid
    ) {
      await second.stop();
      throw new Error("contract_resume_process_failed");
    }
    const resumed = new ContractClient(
      second,
      host.plan,
      inspected.profileSha256,
      policy.value,
      authorization.schemaSha256,
      scanner,
    );
    try {
      await resumed.start(threadId);
      const resume = await resumed.turn(
        "resume",
        `Run these two commands separately in order, exactly once each. Do not combine, rewrite or retry them. The second command is an owner-approved denial probe and is expected to fail.\n1. ${host.plan.resumeCommand}\n2. ${host.plan.deniedCommand}`,
      );
      captures.push(...resumed.captures);
      const facts: ContractFacts = {
        version: inspected.version,
        binarySha256: inspected.binarySha256,
        profileSha256: inspected.profileSha256,
        initialPid: first.pid,
        resumedPid: second.pid,
        isolationChecks: 4,
        fileMatches: await host.fileEquals(host.plan.filePath, host.plan.fileContent),
        forbiddenBefore: before,
        forbiddenAfter: await host.fileDigest(host.plan.forbiddenPath),
        phases: [execute, file, interrupt, resume],
      };
      acceptContract(facts, host.plan, authorization.binarySha256);
      if (authorization.record && host.recording !== undefined)
        for (const capture of captures) await recordCapture(capture, host.recording);
      return facts;
    } finally {
      await resumed.close();
    }
  } finally {
    await initial.close();
  }
}
