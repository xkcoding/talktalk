// Core rows -> component props for the live work surfaces. Pure functions: every value shown comes
// from a row the core sent; a value the core does not send is left out, never invented.
import type { Row, TaskId } from "@talktalk/protocol";

import type { ApprovalCardProjection, QuestionCardProjection } from "../approval/index.ts";
import { formatClockHm } from "../approval/types.ts";
import type {
  FinalizeStepItem,
  PullRequestSummary,
  ReviewEvidenceBundle,
  UnknownEvidenceAttachment,
} from "../review/index.ts";
import type { TaskBoardItem, TaskProjectionRow } from "./board-model.ts";
import type { DispatchAgentOption, DispatchRepoOption, DispatchTemplateOption } from "./dispatch-model.ts";
import { rowsOf, type RowOf } from "./use-topic-rows.ts";

type AgentRow = RowOf<"agent">;

function agentOf(rows: readonly Row[], task: TaskProjectionRow): AgentRow | undefined {
  return rowsOf(rows, "agent").find((a) => a.id === task.instanceId);
}

function agentMono(agent: AgentRow | undefined): string {
  if (agent === undefined) return "?";
  return agent.driver === "codex" ? "Cx" : agent.label.slice(0, 2);
}

export function boardItems(rows: readonly Row[]): TaskBoardItem[] {
  const repos = rowsOf(rows, "repo");
  return rowsOf(rows, "task").map((task) => ({
    task,
    repoLabel: repos.find((r) => r.id === task.repoId)?.label ?? "",
    agentName: agentOf(rows, task)?.label ?? "",
  }));
}

export function taskById(rows: readonly Row[], taskId: TaskId): TaskProjectionRow | undefined {
  return rowsOf(rows, "task").find((t) => t.id === taskId);
}

/** Approval cards for `taskId` (all tasks when omitted); an approval without its attention item is not answerable and is skipped. */
export function approvalCards(rows: readonly Row[], taskId?: TaskId): ApprovalCardProjection[] {
  const attention = rowsOf(rows, "attention");
  const tasks = rowsOf(rows, "task");
  const out: ApprovalCardProjection[] = [];
  for (const approval of rowsOf(rows, "approval")) {
    if (taskId !== undefined && approval.taskId !== taskId) continue;
    const item = attention.find((a) => a.subject.entity === "approval" && a.subject.id === approval.id);
    const task = tasks.find((t) => t.id === approval.taskId);
    if (item === undefined || task === undefined) continue;
    const agent = agentOf(rows, task);
    const changeLabel = task.changeId ?? task.title;
    out.push({
      approval,
      attentionId: item.id,
      agentName: agent?.label ?? "",
      agentMono: agentMono(agent),
      laneLabel: changeLabel,
      changeId: changeLabel,
      impactLine: approval.grantPreview ?? "",
    });
  }
  return out;
}

export function questionCard(rows: readonly Row[], attentionId: string): QuestionCardProjection | null {
  const item = rowsOf(rows, "attention").find((a) => a.id === attentionId);
  if (item === undefined || item.subject.entity !== "question") return null;
  const question = rowsOf(rows, "question").find((q) => q.id === item.subject.id);
  const task = question === undefined ? undefined : taskById(rows, question.taskId);
  if (question === undefined || task === undefined) return null;
  const agent = agentOf(rows, task);
  const changeLabel = task.changeId ?? task.title;
  return {
    question,
    attentionId: item.id,
    agentName: agent?.label ?? "",
    agentMono: agentMono(agent),
    laneLabel: changeLabel,
    changeId: changeLabel,
  };
}

/** The needs-you count is the core's counter row, never `items.length` (INV-ATTN-001, consumer side). */
export function needsYouCount(rows: readonly Row[]): number {
  return rowsOf(rows, "counter").find((c) => c.id === "needs_you")?.value ?? 0;
}

export function evidenceBundle(rows: readonly Row[], task: TaskProjectionRow): ReviewEvidenceBundle | null {
  const evidence = rowsOf(rows, "evidence").find(
    (e) => e.taskId === task.id && e.attemptId === task.attemptId && e.generation === task.generation,
  );
  return evidence === undefined ? null : { evidence, fixRounds: task.fixRounds };
}

export function dispatchOptions(rows: readonly Row[]): {
  readonly repos: DispatchRepoOption[];
  readonly agents: DispatchAgentOption[];
  readonly templates: DispatchTemplateOption[];
} {
  const credentials = rowsOf(rows, "credential");
  const repos = rowsOf(rows, "repo");
  return {
    repos: repos.map((r) => ({
      id: r.id,
      label: r.label,
      checksConfirmed: r.checksConfirmed,
      defaultChecks: r.defaultChecks,
    })),
    agents: rowsOf(rows, "agent").map((a): DispatchAgentOption => {
      const base = { id: a.id, label: a.label, state: a.state, coverageGaps: a.coverageGaps };
      return a.cliVersion === undefined ? base : Object.assign(base, { cliVersion: a.cliVersion });
    }),
    templates: rowsOf(rows, "template").map((t) => ({
      id: t.id,
      repoId: t.repoId,
      label: repos.find((r) => r.id === t.repoId)?.label ?? t.id,
      credentialRefs: t.scope.secrets.map((secret) => {
        const cred = credentials.find((c) => c.id === secret.credentialId);
        return {
          envName: secret.envName,
          credentialName: cred === undefined ? secret.credentialId : `${cred.service} · ${cred.account}`,
        };
      }),
      coverageGaps: [],
    })),
  };
}

type StepRow = RowOf<"step">;

function stepLine(step: StepRow): string {
  return `${formatClockHm(step.since)} ${step.title}`;
}

/** The PR the core reports on the task; CI is the core's aggregate state, shown as one check. */
export function prSummary(task: TaskProjectionRow): PullRequestSummary | null {
  const pr = task.pr;
  if (pr === undefined) return null;
  const ciState = pr.ci === "green" ? "step.done" : pr.ci === "red" ? "step.failed" : "step.running";
  return {
    number: pr.number,
    title: task.title,
    url: pr.url,
    ciChecks: pr.ci === "none" ? [] : [{ id: "ci", name: "CI", state: ciState }],
  };
}

export function finalizeSteps(steps: readonly StepRow[]): FinalizeStepItem[] {
  return steps.map((step) => ({
    id: step.id,
    label: step.title,
    state:
      step.state === "done" || step.state === "fixed"
        ? "step.done"
        : step.state === "failed"
          ? "step.failed"
          : "step.running",
    startedAt: step.since,
    ...(step.detail !== undefined ? { detail: step.detail } : {}),
  }));
}

/**
 * What the core confirmed and what it could not, from its step rows: finished steps are confirmed,
 * a step still running when contact was lost is not. Nothing is inferred beyond the rows.
 */
export function unknownEvidence(steps: readonly StepRow[]): UnknownEvidenceAttachment {
  return {
    confirmedFacts: steps.filter((s) => s.state === "done" || s.state === "fixed").map(stepLine),
    unconfirmedItems: steps.filter((s) => s.state === "running").map(stepLine),
  };
}
