import { newId, offersFor, tierOf, type ApprovalId, type AttentionId, type RiskId } from "@talktalk/protocol";

import type { ApprovalCardProjection, ApprovalProjectionRow } from "../../src/approval/types.ts";

let fixtureSeq = 1;

function nextIdSource() {
  const n = fixtureSeq;
  fixtureSeq += 1;
  return {
    next: () => `01ARZ3NDEKTSV4RRFFQ69G${String(n).padStart(4, "0")}`,
  };
}

export const FIXED_NOW_ISO = "2026-12-10T14:32:00.000Z";
export const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);

export interface ApprovalFixtureOverrides {
  readonly id?: ApprovalId;
  readonly attentionId?: AttentionId;
  readonly state?: ApprovalProjectionRow["state"];
  readonly reason?: ApprovalProjectionRow["reason"];
  readonly since?: string;
  readonly risks?: readonly RiskId[];
  readonly tier?: 1 | 2 | 3;
  readonly action?: Partial<ApprovalProjectionRow["action"]>;
  readonly flags?: readonly "interpreter"[];
  readonly offers?: ApprovalProjectionRow["offers"];
  readonly grantPreview?: string;
  readonly decision?: ApprovalProjectionRow["decision"];
  readonly note?: string;
  readonly agentName?: string;
  readonly agentMono?: string;
  readonly laneLabel?: string;
  readonly changeId?: string;
  readonly impactLine?: string;
  readonly evidenceLines?: readonly (readonly [string, string])[];
  readonly requestedItems?: readonly string[];
  readonly resolvedAt?: string;
}

export function makeApprovalProjection(overrides: ApprovalFixtureOverrides = {}): ApprovalCardProjection {
  const risks: readonly RiskId[] = overrides.risks ?? ["external"];
  const tier = overrides.tier ?? tierOf(risks);
  const offers = overrides.offers ?? [...offersFor(risks)];
  const approval: ApprovalProjectionRow = {
    entity: "approval",
    id: overrides.id ?? newId("approval", nextIdSource()),
    version: 1,
    asOf: FIXED_NOW_ISO,
    state: overrides.state ?? "pending",
    since: overrides.since ?? "2026-12-10T14:30:00.000Z",
    ...(overrides.reason !== undefined ? { reason: overrides.reason } : {}),
    taskId: newId("task", nextIdSource()),
    attemptId: newId("attempt", nextIdSource()),
    generation: 1,
    requestKey: "lane_01ARZ3NDEKTSV4RRFFQ69G0001/1/req-1",
    action: {
      kind: "git_push",
      summary: "git push origin change/add-approval-relay",
      argv: ["git", "push", "origin", "change/add-approval-relay"],
      cwd: "/Users/owner/code/talktalk",
      ...overrides.action,
    },
    risks: [...risks],
    tier,
    flags: overrides.flags !== undefined ? [...overrides.flags] : [],
    offers: [...offers],
    ...(overrides.grantPreview !== undefined ? { grantPreview: overrides.grantPreview } : {}),
    ...(overrides.decision !== undefined ? { decision: overrides.decision } : {}),
    ...(overrides.note !== undefined ? { note: overrides.note } : {}),
  };

  return {
    approval,
    attentionId: overrides.attentionId ?? newId("attention", nextIdSource()),
    agentName: overrides.agentName ?? "Codex",
    agentMono: overrides.agentMono ?? "Cx",
    laneLabel: overrides.laneLabel ?? "approval-relay",
    changeId: overrides.changeId ?? "add-approval-relay",
    impactLine: overrides.impactLine ?? "3 个提交将推送到 github.com/xkcoding/talktalk",
    ...(overrides.evidenceLines !== undefined ? { evidenceLines: overrides.evidenceLines } : {}),
    ...(overrides.requestedItems !== undefined ? { requestedItems: overrides.requestedItems } : {}),
    ...(overrides.resolvedAt !== undefined ? { resolvedAt: overrides.resolvedAt } : {}),
  };
}
