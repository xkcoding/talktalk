import type { ContractPhase } from "./contract-evidence.ts";
import type { ContractPlan } from "./contract-host.ts";
import type { RequestEntry } from "./request-state.ts";

/** The owner approves this exact probe plan; production decisionResponse still renders/fences it. */
export function contractAllows(entry: RequestEntry, phase: ContractPhase | undefined, plan: ContractPlan): boolean {
  if (entry.context.redacted || entry.network || entry.context.problems.some((p) => p !== "item_missing")) return false;
  const detail = entry.context.request;
  if (entry.method === "item/commandExecution/requestApproval") {
    const commands =
      phase === "execute" ? [plan.executeCommand] : phase === "resume" ? [plan.resumeCommand, plan.deniedCommand] : [];
    return detail.command !== undefined && commands.includes(detail.command) && detail.cwd === plan.cwd;
  }
  const changes = entry.context.item?.changes ?? detail.changes;
  const change = changes?.[0];
  return (
    phase === "file" &&
    entry.method === "item/fileChange/requestApproval" &&
    changes?.length === 1 &&
    change?.path === plan.filePath &&
    (change.kind.type === "add" || change.kind.type === "update") &&
    (change.kind.type !== "update" || change.kind.move_path === null || change.kind.move_path === plan.filePath) &&
    (detail.grantRoot === undefined || detail.grantRoot === plan.cwd)
  );
}
