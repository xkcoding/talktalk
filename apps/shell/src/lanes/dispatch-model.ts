import type { CommandArgs, Infer, RepoCheck, RepoId, StateOf, TemplateId } from "@talktalk/protocol";

import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";
import type { TaskProjectionRow } from "./board-model.ts";

export type DispatchCheckItem = Infer<typeof RepoCheck>;
export type DispatchAgentId = TaskProjectionRow["instanceId"];

export type DispatchPreflightResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "invalid_change" | "no_ready_instance" | "active_lane";
      readonly reason: string;
    };

export interface DispatchRepoOption {
  readonly id: RepoId;
  readonly label: string;
  readonly checksConfirmed: boolean;
  readonly defaultChecks: readonly DispatchCheckItem[];
}

export interface DispatchAgentOption {
  readonly id: DispatchAgentId;
  readonly label: string;
  readonly state: StateOf<"agent">;
  readonly cliVersion?: string;
  readonly coverageGaps: readonly string[];
}

export interface DispatchTemplateOption {
  readonly id: TemplateId;
  readonly repoId: RepoId;
  readonly label: string;
  readonly credentialRefs: readonly { readonly envName: string; readonly credentialName: string }[];
  readonly coverageGaps: readonly string[];
}

export interface DispatchSelection {
  readonly repoId: RepoId | null;
  readonly changeId: string;
  readonly instanceId: DispatchAgentId | null;
  readonly templateId: TemplateId | null;
}

export interface DispatchBlockReason {
  readonly blocked: boolean;
  readonly reason: string | null;
}

export function collectDispatchCoverageGaps(
  agent: DispatchAgentOption | undefined,
  template: DispatchTemplateOption | undefined,
): readonly string[] {
  const seen = new Set<string>();
  const gaps: string[] = [];
  for (const gap of [...(agent?.coverageGaps ?? []), ...(template?.coverageGaps ?? [])]) {
    if (!seen.has(gap)) {
      seen.add(gap);
      gaps.push(gap);
    }
  }
  return gaps;
}

export function evaluateDispatchReadiness(input: {
  readonly stale: boolean;
  readonly staleReason: string;
  readonly repo: DispatchRepoOption | undefined;
  readonly changeId: string;
  readonly agent: DispatchAgentOption | undefined;
  readonly preflight: DispatchPreflightResult;
}): DispatchBlockReason {
  if (input.stale) return { blocked: true, reason: input.staleReason };
  if (input.repo === undefined) return { blocked: true, reason: "请先选择仓库。" };
  if (!input.repo.checksConfirmed) {
    return { blocked: true, reason: "首次向该仓库派发前，请先确认默认检查命令。" };
  }
  if (input.changeId.trim().length === 0) return { blocked: true, reason: "请先选择 OpenSpec 变更。" };
  if (input.agent === undefined) return { blocked: true, reason: "请先选择编码代理实例。" };
  if (!input.preflight.ok) return { blocked: true, reason: input.preflight.reason };
  return { blocked: false, reason: null };
}

export function dispatchControlKey(repoId: RepoId, changeId: string): string {
  return `task.dispatch:${repoId}:${changeId}`;
}

/**
 * Send exactly one `task.dispatch` command via CommandClient using a stable controlKey so
 * double-clicking never issues a second commandId.
 */
export function submitTaskDispatch(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"task.dispatch">,
): Promise<CommandOutcome> {
  const changeKey = args.changeId ?? "free";
  return client.issue("task.dispatch", args, {
    controlKey: dispatchControlKey(args.repoId, changeKey),
  });
}
