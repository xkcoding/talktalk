import { s, stateIds, reasonIds, fields, type Infer } from "@talktalk/protocol";

import { mandateOf } from "../authz/mandate/persist.ts";
import type { Registry } from "../store/registry.ts";
import { entityTableSql, recordTableSql } from "../store/schema.ts";
import type { FieldPatch, ReadContext, StateRow, Writes } from "../store/types.ts";
import { move, type Attempt } from "./domain/task-machine.ts";
import { laneFields } from "./git-identity.ts";
import { stopEffect } from "./stop.ts";

export function registerRows(registry: Registry) {
  const names = ["attempt", "binding", "candidate", "offset"];
  registry.registerMigrations("dispatch", [
    {
      version: 1,
      sql: [entityTableSql("dispatch_tasks"), ...names.map((name) => recordTableSql("dispatch_" + name))].join("\n"),
    },
  ]);
  registry.registerEntity({ entity: "task", table: "dispatch_tasks", topic: "tasks" });
  for (const name of names)
    registry.registerRecordKind({ kind: "dispatch." + name, table: "dispatch_" + name, topic: "dispatch" });
}

const attemptSchema = s.object({
  taskId: s.id("task"),
  attemptId: s.id("attempt"),
  generation: fields.generation,
  laneId: s.id("lane"),
  controlVersion: s.int({ min: 1 }),
  state: s.enum(stateIds("task")),
  reason: s.nullable(s.enum(reasonIds("task"))),
  fixRounds: s.int({ min: 0, max: 2 }),
});
const location = s.object({
  repo: fields.absPath,
  ...laneFields,
  baseSha: fields.sha,

  targetBranch: s.string({ min: 1, max: 255 }),
  changeId: fields.changeId,
  instanceId: s.id("agent"),
});
export type Location = Infer<typeof location>;
export function decodeTask(row: StateRow | undefined) {
  if (!row || row.entity !== "task") return undefined;
  const mandate = mandateOf(row);
  const decoded = attemptSchema.decode({
    ...row.fields,
    taskId: row.id,
    state: row.state,
    reason: row.reason ?? null,
    fixRounds: row.fields["used"],
  });
  const place = location.decode(row.fields);
  if (
    !decoded.ok ||
    !place.ok ||
    !mandate ||
    mandate.subject.id !== row.id ||
    mandate.scope.worktree !== place.value.worktreePath
  )
    return undefined;
  return { row, a: decoded.value, place: place.value, mandate };
}
export function current(ctx: ReadContext, id: string) {
  const task = decodeTask(ctx.get("task", id));
  if (!task) return undefined;
  const record = ctx.record("dispatch.attempt", task.a.attemptId);
  if (!record || record.fields["taskId"] !== id) return undefined;
  return { ...task, record };
}
export type Current = NonNullable<ReturnType<typeof current>>;

export function workBudgetApplies({ a }: Current) {
  return (
    ["queued", "running", "waiting_approval", "verifying"].includes(a.state) ||
    (a.state === "blocked" && a.reason !== "merge_conflict" && a.reason !== "remote_diverged")
  );
}
export function pastDeadline(t: Current, now: number) {
  const start = t.row.fields["startedMs"];
  return typeof start === "number" && now >= start + t.mandate.budget.wallClockMs;
}
export function controlFields(a: Attempt, max: number) {
  return {
    attemptId: a.attemptId,
    generation: a.generation,
    laneId: a.laneId,
    controlVersion: a.controlVersion,
    used: a.fixRounds,
    fixRounds: { used: a.fixRounds, max },
  };
}
export const reconnectMessage = "工作区进程仍在运行，尚未重新连接。请检查进程状态后重启核心以重试。";

// A bound session can settle an unanswered probe. Once recovery itself
// stalled, queued traffic can still arrive without a successful attachment.
export function awaitingAttachment(t: Current) {
  return t.row.fields["reconnectPending"] === true && t.row.fields["reconnectReason"] !== "probe_pending";
}

export function resumeReconnect(t: Current) {
  const values = t.row.fields;
  return t.a.state === "blocked" &&
    t.a.reason === "owner_input" &&
    values["reconnectBlocked"] &&
    !values["blockedReport"] &&
    !values["questionId"]
    ? move(t.a, "running")
    : t.a;
}

export function update(t: Current, next: Attempt, decider: string, patch: FieldPatch = {}): Writes {
  if (t.a.attemptId !== next.attemptId) throw new RangeError("Attempt changed");
  const refs = { attemptId: next.attemptId, generation: next.generation };
  const clearPending =
    t.row.fields["reconnectPending"] &&
    (Object.hasOwn(patch, "reconnectPending") ||
      (patch["sessionEnded"] && !awaitingAttachment(t)) ||
      next.state !== t.a.state ||
      next.reason !== t.a.reason);
  return {
    ...(t.a.state !== next.state && ["failed", "cancelled", "outcome_unknown", "done"].includes(next.state)
      ? { effects: [stopEffect(next)] }
      : {}),
    changes: [
      {
        op: "update",
        entity: "task",
        id: next.taskId,
        expectedVersion: t.row.version,
        state: next.state,
        reason: next.reason,
        decider,
        refs,
        fields: {
          ...patch,
          ...(clearPending
            ? {
                reconnectPending: undefined,
                reconnectReason: undefined,
                ...(t.row.fields["reconnectBlocked"] ? { reconnectBlocked: undefined, text: patch["text"] } : {}),
              }
            : {}),
          ...controlFields(next, t.mandate.budget.maxFixRounds),
        },
      },
    ],
    records: [
      {
        op: "update",
        kind: "dispatch.attempt",
        id: next.attemptId,
        expectedVersion: t.record.version,
        fields: { ...next },
        decider,
      },
    ],
  };
}
