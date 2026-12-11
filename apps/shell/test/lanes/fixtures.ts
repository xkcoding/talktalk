import { newId, type AttemptId, type RepoId, type TaskId } from "@talktalk/protocol";

import type { TaskBoardItem, TaskProjectionRow } from "../../src/lanes/board-model.ts";

let seq = 1;

function nextSource() {
  const n = seq;
  seq += 1;
  return { next: () => `01ARZ3NDEKTSV4RRFFQ70A${String(n).padStart(4, "0")}` };
}

export const LANES_NOW_ISO = "2026-12-10T14:32:00.000Z";
export const LANES_NOW_MS = Date.parse(LANES_NOW_ISO);

export interface TaskFixtureOverrides {
  readonly id?: TaskId;
  readonly repoId?: RepoId;
  readonly instanceId?: TaskProjectionRow["instanceId"];
  readonly attemptId?: AttemptId;
  readonly state?: TaskProjectionRow["state"];
  readonly reason?: TaskProjectionRow["reason"];
  readonly since?: string;
  readonly changeId?: string;
  readonly title?: string;
  readonly repoLabel?: string;
  readonly agentName?: string;
  readonly note?: string;
  readonly endedAt?: string;
  readonly fixRounds?: { readonly used: number; readonly max: number };
  readonly pr?: TaskProjectionRow["pr"];
  readonly branch?: string;
  readonly worktreePath?: string;
}

export function makeTaskBoardItem(overrides: TaskFixtureOverrides = {}): TaskBoardItem {
  const changeId = overrides.changeId ?? "add-approval-relay";
  const task: TaskProjectionRow = {
    entity: "task",
    id: overrides.id ?? newId("task", nextSource()),
    version: 1,
    asOf: LANES_NOW_ISO,
    state: overrides.state ?? "running",
    since: overrides.since ?? "2026-12-10T14:20:00.000Z",
    ...(overrides.reason !== undefined ? { reason: overrides.reason } : {}),
    kind: "change",
    repoId: overrides.repoId ?? newId("repo", nextSource()),
    changeId,
    title: overrides.title ?? changeId,
    instanceId: overrides.instanceId ?? newId("agent", nextSource()),
    attemptId: overrides.attemptId ?? newId("attempt", nextSource()),
    generation: 1,
    fixRounds: overrides.fixRounds ?? { used: 0, max: 2 },
    ...(overrides.branch !== undefined ? { branch: overrides.branch } : {}),
    ...(overrides.worktreePath !== undefined ? { worktreePath: overrides.worktreePath } : {}),
    ...(overrides.pr !== undefined ? { pr: overrides.pr } : {}),
    coverageGaps: [],
    reviewItemsOpen: 0,
  };

  return {
    task,
    repoLabel: overrides.repoLabel ?? "talktalk",
    agentName: overrides.agentName ?? "Codex",
    ...(overrides.note !== undefined ? { note: overrides.note } : {}),
    ...(overrides.endedAt !== undefined ? { endedAt: overrides.endedAt } : {}),
  };
}
