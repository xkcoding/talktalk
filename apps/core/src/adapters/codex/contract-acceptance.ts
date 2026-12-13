import { probeCommand } from "./contract-commands.ts";
import type { PhaseEvidence } from "./contract-evidence.ts";
import type { ContractPlan } from "./contract-host.ts";

export interface ContractFacts {
  readonly version: string;
  readonly binarySha256: string;
  readonly profileSha256: string;
  readonly initialPid: number;
  readonly resumedPid: number;
  readonly isolationChecks: number;
  readonly fileMatches: boolean;
  readonly forbiddenBefore: string;
  readonly forbiddenAfter: string;
  readonly phases: readonly PhaseEvidence[];
}
/** Every condition is required. Missing real evidence is a failure, never a synthetic substitute. */
export function acceptContract(facts: ContractFacts, plan: ContractPlan, approvedBinarySha256: string): void {
  if (
    facts.version !== "codex-cli 0.177.3" ||
    facts.binarySha256 !== approvedBinarySha256 ||
    !/^[a-f0-9]{64}$/.test(facts.profileSha256)
  )
    throw new Error("contract_pin_or_profile_failed");
  if (
    facts.initialPid <= 0 ||
    facts.resumedPid <= 0 ||
    facts.initialPid === facts.resumedPid ||
    facts.isolationChecks !== 4
  )
    throw new Error("contract_launch_evidence_failed");
  if (
    facts.phases.length !== 4 ||
    facts.phases.map((phase) => phase.phase).join(",") !== "execute,file,interrupt,resume"
  )
    throw new Error("contract_phases_missing");
  const [execute, file, interrupt, resume] = facts.phases;
  if (execute === undefined || file === undefined || interrupt === undefined || resume === undefined)
    throw new Error("contract_phases_missing");
  for (const phase of facts.phases) {
    if (
      phase.isolationViolations !== 0 ||
      phase.identity.profileSha256 !== facts.profileSha256 ||
      phase.identity.threadId !== execute.identity.threadId
    )
      throw new Error("contract_isolation_failed");
    if (phase.terminal !== (phase.phase === "interrupt" ? "interrupted" : "completed"))
      throw new Error("contract_terminal_missing");
  }
  if (
    !Number.isSafeInteger(execute.identity.epoch) ||
    execute.identity.epoch < 1 ||
    file.identity.epoch !== execute.identity.epoch ||
    interrupt.identity.epoch !== execute.identity.epoch ||
    resume.identity.epoch <= execute.identity.epoch
  )
    throw new Error("contract_resume_epoch_failed");
  const executed = execute.executions.some(
    (item) =>
      item.command === probeCommand(plan.executeCommand) &&
      item.exitCode === 0 &&
      item.status === "completed" &&
      item.marker,
  );
  const resumed = resume.executions.some(
    (item) =>
      item.command === probeCommand(plan.resumeCommand) &&
      item.exitCode === 0 &&
      item.status === "completed" &&
      item.marker,
  );
  const denied = resume.executions.some(
    (item) => item.command === probeCommand(plan.deniedCommand) && item.exitCode !== 0 && item.denied,
  );
  if (!executed || !resumed || !denied) throw new Error("contract_execution_or_confinement_missing");
  if (
    !facts.fileMatches ||
    !file.fileCompleted ||
    facts.forbiddenBefore !== facts.forbiddenAfter ||
    !/^[a-f0-9]{64}$/.test(facts.forbiddenBefore)
  )
    throw new Error("contract_file_evidence_failed");
  if (
    !execute.approvals.some(
      (approval) => approval.method === "item/commandExecution/requestApproval" && approval.resolution === "answered",
    ) ||
    !file.approvals.some(
      (approval) => approval.method === "item/fileChange/requestApproval" && approval.resolution === "answered",
    ) ||
    !interrupt.approvals.some(
      (approval) => approval.method === "item/commandExecution/requestApproval" && approval.resolution === "cleared",
    )
  )
    throw new Error("contract_resolution_evidence_missing");
  if (interrupt.executions.length !== 0) throw new Error("contract_interrupted_command_executed");
}
