import { isPlainObject, type RpcId } from "@talktalk/protocol";

import type { ContractPhase } from "./contract-evidence.ts";
import type { ContractPlan } from "./contract-host.ts";
import type { Envelope } from "./envelope.ts";
import type { RequestEntry } from "./request-state.ts";

/** Build the only approved display form from the plan. Never parse or normalize incoming shell text. */
export function probeCommand(inner: string): string {
  if (!/^[a-zA-Z0-9_./ >-]+$/.test(inner)) throw new Error("contract_probe_invalid");
  return `/bin/zsh -c '${inner}'`;
}

interface Started {
  readonly itemId: string;
  readonly turnId: string;
  request?: RpcId;
  completed: boolean;
}

function matches(
  fields: Record<string, unknown>,
  inner: string,
  cwd: string,
  stage: "approval" | "item/started" | "item/completed",
): boolean {
  const item = stage !== "approval";
  const actions = fields["commandActions"];
  if (!Array.isArray(actions) || actions.length !== 1) return false;
  const action: unknown = actions[0];
  return (
    isPlainObject(action) &&
    Object.keys(action).length === 2 &&
    action["type"] === "unknown" &&
    action["command"] === inner &&
    fields["cwd"] === cwd &&
    fields["command"] === probeCommand(inner) &&
    (fields["login"] === undefined || fields["login"] === false) &&
    (fields["shell"] === undefined || fields["shell"] === "/bin/zsh") &&
    (fields["environmentId"] == null || fields["environmentId"] === "local") &&
    ((!item && fields["source"] === undefined) ||
      fields["source"] === "agent" ||
      (stage === "item/completed" && fields["source"] === "unifiedExecStartup")) &&
    ((!item && fields["pluginId"] === undefined) || fields["pluginId"] === null) &&
    ((!item && fields["scriptPath"] === undefined) || fields["scriptPath"] === null)
  );
}

/** Approval params omit provenance. Only a previously checked item can supply it. */
export class ContractCommands {
  readonly #started = new Map<string, Started>();
  readonly #plan: ContractPlan;
  constructor(plan: ContractPlan) {
    this.#plan = plan;
  }
  reset(): void {
    this.#started.clear();
  }
  observe(frame: Envelope, phase: ContractPhase | undefined, threadId: string | undefined): void {
    if ((frame.kind !== "request" && frame.kind !== "notification") || !isPlainObject(frame.params)) return;
    const params = frame.params;
    const item = params["item"];
    const turnId = params["turnId"];
    const scoped =
      threadId !== undefined && params["threadId"] === threadId && typeof turnId === "string" && turnId.length > 0;
    if (frame.kind === "request") {
      // Leave unmatched requests unverified so production sends decline before closing.
      if (
        frame.method !== "item/commandExecution/requestApproval" ||
        !scoped ||
        params["kind"] !== "command" ||
        params["approvalId"] != null ||
        params["additionalPermissions"] != null ||
        params["networkApprovalContext"] != null
      )
        return;
      for (const [inner, started] of this.#started) {
        if (
          started.itemId === params["itemId"] &&
          started.turnId === turnId &&
          !started.completed &&
          started.request === undefined &&
          matches(params, inner, this.#plan.cwd, "approval")
        ) {
          started.request = frame.id;
        }
      }
      return;
    }
    const stage = frame.method;
    if (
      (stage !== "item/started" && stage !== "item/completed") ||
      !isPlainObject(item) ||
      item["type"] !== "commandExecution"
    )
      return;
    const plan = this.#plan;
    const candidates =
      phase === "execute"
        ? [plan.executeCommand]
        : phase === "resume"
          ? [plan.resumeCommand, plan.deniedCommand]
          : phase === "interrupt"
            ? [plan.interruptCommand]
            : [];
    const inner = candidates.find((probe) => matches(item, probe, plan.cwd, stage));
    const itemId = item["id"];
    if (!scoped || !inner || typeof itemId !== "string" || !itemId) throw new Error("contract_command_refused");
    const prior = this.#started.get(inner);
    if (stage === "item/started") {
      if (prior || Array.from(this.#started.values()).some((other) => other.itemId === itemId))
        throw new Error("contract_command_duplicate");
      this.#started.set(inner, { itemId, turnId, completed: false });
    } else {
      if (!prior || prior.completed || prior.itemId !== itemId || prior.turnId !== turnId)
        throw new Error("contract_command_unbound");
      prior.completed = true;
    }
  }
  verified(entry: RequestEntry): boolean {
    if (
      entry.method !== "item/commandExecution/requestApproval" ||
      entry.context.redacted ||
      entry.network ||
      entry.context.problems.length ||
      !entry.decisionsValid
    )
      return false;
    for (const [inner, started] of this.#started) {
      if (
        started.request === entry.request.rpcId &&
        started.itemId === entry.itemId &&
        started.turnId === entry.turnId &&
        entry.context.request.command === probeCommand(inner) &&
        entry.context.item?.command === entry.context.request.command &&
        entry.context.request.cwd === this.#plan.cwd
      )
        return true;
    }
    return false;
  }
}
