import { s, fields, type TaskId } from "@talktalk/protocol";

import { acceptanceSchema, sameCandidate } from "../dispatch/domain/done-guard.ts";
import { move, fence, matches } from "../dispatch/domain/task-machine.ts";
import { trigger } from "../dispatch/quiescence.ts";
import { finalize, registerFinalize } from "../dispatch/review-actions.ts";
import { current, update, decodeTask } from "../dispatch/rows.ts";
import { candidateOf } from "../dispatch/verification-port.ts";
import type { Store } from "../store/store.ts";
import type { Handler, JsonObject, FieldPatch } from "../store/types.ts";
import { sealIndex } from "./accept.ts";
import { finalPort, indexFor, type FinalOptions } from "./final-port.ts";
import { finalizeSequence, finalizeStarted, registerSteps, type Fact, type Stage } from "./finalize.ts";
import { hooksFor } from "./hooks.ts";
import { internal, lockName } from "./lock.ts";

const rule = "rule:verification.finalize";
function finishStep(stage: Stage, status: Fact["status"]): Handler<JsonObject> {
  return (ctx) => {
    const { taskId: id, evidenceRef, mergeRef, archive } = stage;
    const t = current(ctx, id);
    const confirmed = acceptanceSchema.decode(t?.row.fields["acceptance"]);
    const candidate = t && candidateOf(t);
    if (
      !t ||
      !confirmed.ok ||
      !candidate ||
      !sameCandidate(confirmed.value.candidate, candidate) ||
      confirmed.value.evidenceRef !== evidenceRef ||
      t.a.state !== "finalizing"
    )
      return { result: { ignored: true } };
    const transition = (report: Parameters<typeof finalize>[3]) => finalize(id, t.a.attemptId, candidate, report)(ctx);
    const saved: FieldPatch = archive ? { archiveSha: archive } : {};
    if (status === "changed")
      return {
        result: {},
        ...update(t, move(t.a, "verifying"), rule, {
          ...saved,
          candidate: undefined,
          evidence: undefined,
          acceptance: undefined,
          sample: undefined,
        }),
        ...trigger(t, ""),
      };
    if (status === "pr_closed")
      return {
        result: {},
        ...update(t, move(t.a, "blocked", "owner_input"), rule, {
          ...saved,
          finalizeBlock: "pr_closed",
          text: `此分支的拉取请求 #${stage.pr} 已关闭，请核对后再处理。`,
        }),
      };
    if (status === "merge_conflict" || status === "remote_diverged")
      return transition({ type: "blocked", reason: status });
    if (status === "reverifyFailed" && mergeRef) return transition({ type: "reverifyFailed", evidenceRef: mergeRef });
    if (status === "archive_unconfirmed" || status === "unknown" || status === "verify_unclear") {
      const reason = stage.step === "archive" ? "archive_unconfirmed" : "verify_unclear";
      return {
        result: {},
        ...update(t, move(t.a, "outcome_unknown", reason), rule, { ...saved, unconfirmedStep: stage.step }),
      };
    }
    if (stage.step === "cleanup") {
      if (status === "ok") return transition({ type: "mergeConfirmed" });
      return {
        result: {},
        ...update(t, move(t.a, "awaiting_review"), rule, {
          text: status === "unpushed" ? "工作区有未推送的提交，已保留。" : "工作区有未提交的改动，已保留。",
          cleanupHeld: true,
        }),
      };
    }
    let merged: FieldPatch = {};
    if (mergeRef) {
      const checked = sealIndex.decode(ctx.record("evidence.bundle", mergeRef)?.fields);
      if (!checked.ok || checked.value.taskId !== id || checked.value.candidate.candidateSha !== stage.tip)
        throw Error("Unbound merge");
      const { candidate: next, digest, incomplete } = checked.value;
      const proof = { candidate: next, evidenceRef: mergeRef };
      merged = {
        candidate: next,
        evidence: { ...proof, outcome: incomplete ? "infra_fail" : "pass", bundleDigest: digest },
        acceptance:
          status === "ok"
            ? {
                ...proof,
                by: "rule:verification.target-moved",
                original: confirmed.value.by === "owner" ? confirmed.value : confirmed.value.original,
              }
            : undefined,
      };
    }
    if (status === "awaiting_review")
      return { result: {}, ...update(t, move(t.a, "awaiting_review"), rule, { ...saved, ...merged }) };
    if (status !== "ok" || !stage.pr) throw Error("Missing PR confirmation");
    return {
      result: {},
      ...update(t, move(t.a, "awaiting_merge"), rule, {
        ...saved,
        ...merged,
        pushedSha: stage.tip,
        lastObservation: undefined,
        observedHead: undefined,
        text: undefined,
        pr: { number: stage.pr, ci: "pending" },
      }),
    };
  };
}
type Task = NonNullable<ReturnType<typeof decodeTask>>;
type Settings = (t: Task) => FinalOptions;
export function lifecycle(store: Store, options: Settings) {
  const running = new Map<TaskId, Promise<void>>();
  const failures: unknown[] = [];
  const task = (id: TaskId) => decodeTask(store.snapshot(["tasks"]).rows.find((r) => r.id === id));
  async function drive(id: TaskId) {
    const t = task(id);
    if (!t || t.a.state !== "finalizing") return;
    const proof = acceptanceSchema.decode(t.row.fields["acceptance"]);
    if (!proof.ok) throw Error("Missing authorization");
    const { candidate, evidenceRef } = proof.value;
    const index = indexFor(store, evidenceRef, id);
    if (!sameCandidate(index.candidate, candidate)) throw Error("Stale evidence");
    const prior = s.object({ number: s.int({ min: 1 }) }).decode(t.row.fields["pr"]);
    const archive = fields.sha.decode(t.row.fields["archiveSha"]);
    const cleanup = t.row.fields["cleanupReady"] === true;
    const pushed = fields.sha.decode(t.row.fields["pushedSha"]);
    const settings = options(t);
    const result = await finalizeSequence(
      store,
      {
        taskId: id,
        evidenceRef,
        name: await lockName({
          worktreePath: t.place.repo,
          ...(t.place.alternatesDigest ? { alternatesDigest: t.place.alternatesDigest } : {}),
        }),
        tip: cleanup && pushed.ok ? pushed.value : candidate.headSha,
        target: candidate.targetSha,
        cleanup,
        ...(archive.ok ? { archive: archive.value } : {}),
        ...(prior.ok ? { pr: prior.value.number } : {}),
        preconditions: [{ kind: "attempt.current", ref: id, expected: fence(t.a) }],
      },
      finalPort(store, t.place, settings),
      hooksFor(settings).finalStep,
    );
    if (result.status === "waiting") {
      store.ports.scheduler.after(1000, () => start(id));
      return;
    }
    const settled = await store.commit(internal(store, "finalize.result"), finishStep(result.stage, result.status));
    if (!settled.ok) throw Error(settled.error.code);
  }
  function start(id: TaskId) {
    if (running.has(id)) return;
    const initial = task(id);
    if (!initial || initial.a.state !== "finalizing") return;
    const work = drive(id)
      .catch(async () => {
        const result = await store.commit(internal(store, "finalize.interrupted"), (ctx) => {
          const t = current(ctx, id);
          if (!t || !matches(t.a, fence(initial.a)) || t.a.state !== "finalizing") return { result: {} };
          const proof = acceptanceSchema.decode(t.row.fields["acceptance"]);
          if (!proof.ok || finalizeStarted(ctx, id, proof.value.evidenceRef))
            return {
              result: {},
              ...update(t, move(t.a, "outcome_unknown", "verify_unclear"), rule, {
                text: "操作结果未确认，请核对后再处理。",
              }),
            };
          return {
            result: {},
            ...update(t, move(t.a, "awaiting_review"), rule, {
              text: "暂时无法完成操作，已保留验收记录。请检查仓库和验证证据后重试。",
            }),
          };
        });
        if (!result.ok) throw Error(result.error.code);
      })
      .catch((error: unknown) => {
        failures.push(error);
      })
      .finally(() => {
        running.delete(id);
      });
    running.set(id, work);
  }
  registerSteps(store.registry, async (stage) => {
    const t = task(stage.taskId);
    return t ? finalPort(store, t.place, options(t)).probe(stage) : undefined;
  });
  registerFinalize(store.registry, async (msg) => {
    start(msg.attempt.taskId);
  });
  return {
    start,
    failures,
    recover() {
      for (const row of store.snapshot(["tasks"]).rows) {
        const t = decodeTask(row);
        if (t?.a.state === "finalizing") start(t.a.taskId);
      }
    },
    async idle() {
      await Promise.all(running.values());
      if (failures.length) throw failures[0];
    },
  };
}
