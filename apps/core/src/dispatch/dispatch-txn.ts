import { basename, dirname, join } from "node:path";

import { errorFrom, type TaskId } from "@talktalk/protocol";

import type { Capabilities } from "../adapters/contract.ts";
import { instantiateMandate } from "../authz/mandate/model.ts";
import { mandateCreation } from "../authz/mandate/persist.ts";
import { MANDATE_VERSION_PRECONDITION } from "../authz/register.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { Store } from "../store/store.ts";
import type { Command, Handler, JsonObject } from "../store/types.ts";
import { denied, nextGeneration } from "./domain/owner-commands.ts";
import { initial, fence } from "./domain/task-machine.ts";
import { type Base, type Request, gateTopics, checkAlternates, validateBase, recheck, checkSnapshot } from "./gate.ts";
import { current, controlFields } from "./rows.ts";
import { stopEffect } from "./stop.ts";

type Replacement = { taskId: TaskId; action: "retry" | "redispatch" };
type Config = { repo: string; root?: string; capabilities: Capabilities };
export function naming(repo: string, changeId: string, ordinal: number, root = dirname(repo)) {
  const suffix = "-g" + ordinal;
  const gitCommonDir = join(repo, ".git");
  return {
    gitCommonDir,
    worktreeAdminDir: join(gitCommonDir, "worktrees", changeId + suffix),
    worktreePath: join(root, basename(repo) + ".worktrees", changeId + suffix),
    branch: "change/" + changeId + (ordinal === 1 ? "" : suffix),
  };
}

export function createTask(req: Request, base: Base, config: Config, replace?: Replacement): Handler<JsonObject> {
  return (ctx) => {
    const reject = (error: ReturnType<typeof errorFrom>) => ({
      reject: error,
      record: {
        audit: [{ entity: "dispatch", id: ctx.command.commandId, decider: "rule:dispatch.gate", reason: error.code }],
      },
    });
    if (ctx.command.actor !== "owner") return reject(denied().reject);
    const old = replace && current(ctx, replace.taskId);
    if (
      replace &&
      (!old ||
        old.row.fields["repoId"] !== req.repoId ||
        old.place.changeId !== req.changeId ||
        old.place.repo !== config.repo ||
        old.place.instanceId !== req.instanceId ||
        old.place.targetBranch !== base.targetBranch)
    )
      return reject(errorFrom("stale_generation", "Task no longer matches"));
    const gate = recheck(ctx, req, replace?.taskId);
    if ("reject" in gate) return reject(gate.reject);
    const attempts = ctx.records("dispatch.attempt");
    const changed = checkAlternates(attempts, config.repo, req.repoId, base.alternatesDigest);
    if (changed) return reject(changed.reject);
    const allocate = () => ({ attemptId: ctx.newId("attempt"), laneId: ctx.newId("lane") });
    const result =
      old && replace
        ? nextGeneration(old.a, ctx.command.actor, replace.action, allocate)
        : { attempt: initial(ctx.newId("task"), ctx.newId("attempt"), ctx.newId("lane")) };
    if ("reject" in result) return reject(result.reject);
    const a = result.attempt;
    const { taskId, attemptId, laneId, generation } = a;
    // A new task starts at generation one even when an older task kept its tree.
    const prior = attempts.filter(
      ({ fields }) => fields["repoId"] === req.repoId && fields["changeId"] === req.changeId,
    );
    const paths = naming(config.repo, req.changeId, prior.length + 1, config.root);
    const authorization = instantiateMandate({
      mandateId: ctx.newId("mandate"),
      template: gate.template,
      subject: { kind: "task", id: taskId },
      grantedBy: { kind: "owner_action", ref: ctx.command.commandId },
      intent: "explicit",
      capabilities: config.capabilities,
      worktree: paths.worktreePath,
      expiresAt: null,
    });
    if (!authorization.ok)
      return reject(errorFrom("gate_refused", "Invalid mandate", { details: { reason: "template_missing" } }));
    const { mandate } = authorization;
    const creation = mandateCreation(mandate);
    const place = { ...req, ...base, ...paths, repo: config.repo };
    const fields = {
      ...place,
      ...creation.fields,
      ...controlFields(a, mandate.budget.maxFixRounds),
      startedMs: ctx.nowMs,
      kind: "change",
      title: req.changeId,
      coverageGaps: mandate.coverageGaps,
      reviewItemsOpen: 0,
    };
    const decider = "owner";
    return {
      result: replace
        ? replace.action === "retry"
          ? { attemptId, generation }
          : { attemptId }
        : { taskId, attemptId },
      changes: [
        old
          ? {
              op: "update",
              entity: "task",
              id: taskId,
              expectedVersion: old.row.version,
              state: "queued",
              reason: null,
              fields: { ...Object.fromEntries(Object.keys(old.row.fields).map((k) => [k, undefined])), ...fields },
              decider,
            }
          : { op: "insert", entity: "task", id: taskId, state: "queued", fields, decider },
      ],
      records: [
        {
          op: "insert",
          kind: "dispatch.attempt",
          id: attemptId,
          fields: { ...a, ...place, startedMs: ctx.nowMs, mandateId: mandate.id },
          decider,
        },
        { op: "insert", kind: "dispatch.binding", id: laneId, fields: { taskId, attemptId, generation }, decider },
      ],
      audit: [
        creation.audit,
        { entity: "task", id: taskId, decider: "rule:dispatch.gate", refs: { ...base, attemptId } },
      ],
      supersede: old ? [{ serialKey: "attempt:" + old.a.attemptId, reason: "new_generation", decider }] : [],
      timers: [
        {
          op: "arm",
          kind: "dispatch.budget",
          id: "budget:" + attemptId,
          subject: taskId,
          dueAt: ctx.nowMs + mandate.budget.wallClockMs,
        },
      ],
      effects: [
        ...(old ? [{ ...stopEffect(old.a), dedupeKey: "retire:" + old.a.attemptId }] : []),
        {
          type: "dispatch.worktree",
          subject: taskId,
          dedupeKey: "worktree:" + attemptId,
          serialKey: "attempt:" + attemptId,
          payload: { ...place, ...fence(a) },
          preconditions: [
            { kind: MANDATE_VERSION_PRECONDITION, ref: taskId, expected: mandate.version },
            { kind: "attempt.current", ref: taskId, expected: fence(a) },
          ],
        },
      ],
    };
  };
}

export async function dispatch(
  store: Store,
  command: Command,
  req: Request,
  config: Config & { targetBranch: string; redactor: Redactor },
  replace?: Replacement,
) {
  const snapshot = store.snapshot(gateTopics);
  const pre = checkSnapshot(snapshot, req, replace?.taskId);
  const checked =
    command.actor !== "owner"
      ? denied()
      : "reject" in pre
        ? pre
        : await validateBase(
            config.repo,
            req.changeId,
            config.targetBranch,
            config.redactor,
            !!replace,
            snapshot.records,
            req.repoId,
          );
  if ("reject" in checked)
    return store.commit(command, () => ({
      ...checked,
      record: {
        audit: [
          { entity: "dispatch", id: command.commandId, decider: "rule:dispatch.gate", reason: checked.reject.code },
        ],
      },
    }));
  return store.commit(command, createTask(req, checked.base, config, replace));
}
