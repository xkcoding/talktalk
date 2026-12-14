import { fields, s, type Infer, type TaskId, type EvidenceId } from "@talktalk/protocol";

import { probeHandler, resultHandler } from "../store/outbox-rules.ts";
import type { Registry } from "../store/registry.ts";
import type { Store } from "../store/store.ts";
import type { Precondition, ReadContext } from "../store/types.ts";
import { acquire, guard, internal, owns, registerLock, release, renew, type Lock } from "./lock.ts";

export const sequence = ["work", "archive", "target", "push", "pr", "cleanup"] as const;
export type Step = (typeof sequence)[number];
const input = s.object({
  taskId: s.id("task"),
  evidenceRef: s.id("evidence"),
  step: s.enum(sequence),
  tip: fields.sha,
  target: fields.sha,
  archive: s.optional(fields.sha),
  mergeRef: s.optional(s.id("evidence")),
  pr: s.optional(s.int({ min: 1 })),
});
export type Stage = Infer<typeof input>;
const fact = s.object({
  status: s.enum([
    "ok",
    "changed",
    "archive_unconfirmed",
    "merge_conflict",
    "remote_diverged",
    "pr_closed",
    "awaiting_review",
    "reverifyFailed",
    "verify_unclear",
    "unknown",
    "extra_work",
    "unpushed",
  ] as const),
  tip: s.optional(fields.sha),
  target: s.optional(fields.sha),
  archive: s.optional(fields.sha),
  mergeRef: s.optional(s.id("evidence")),
  pr: s.optional(s.int({ min: 1 })),
});
export type Fact = Infer<typeof fact>;
export type FinalPort = {
  check: (stage: Stage) => Promise<boolean>;
  run: (stage: Stage) => Promise<Fact>;
  probe: (stage: Stage) => Promise<Fact | undefined>;
};
type FinalJob = {
  taskId: TaskId;
  evidenceRef: EvidenceId;
  name: string;
  tip: string;
  target: string;
  cleanup?: boolean;
  pr?: number;
  archive?: string;
  preconditions: Precondition[];
};
const type = "verification.final";
// Only an unsent attempt can be offered again as a simple owner retry.
export function finalizeStarted(ctx: ReadContext, id: TaskId, evidenceRef: EvidenceId) {
  return ctx.outboxFor(type, id).some((row) => {
    if (row.status === "in_flight") return true;
    if (row.status !== "done" && row.status !== "unknown" && row.status !== "failed") return false;
    const stage = input.decode(row.payload);
    return !stage.ok || stage.value.evidenceRef === evidenceRef;
  });
}
export function registerSteps(registry: Registry, probe: FinalPort["probe"]) {
  registerLock(registry);
  registry.registerEffect({
    type,
    class: "probeable",
    deadlineMs: 120000,
    probe: {
      maxErrors: 1,
      async run(row) {
        const stage = input.decode(row.payload);
        if (!stage.ok) return { kind: "not_confirmed" };
        const result = await probe(stage.value);
        return result?.status === "ok" ? { kind: "confirmed" } : { kind: "not_confirmed" };
      },
    },
  });
}
export type CrashPoint = (step: Step, when: "before" | "after") => void;
const unknown: Fact = { status: "unknown" };

// C1 owns claims, in-flight fencing and recovery. This worker awaits each
// receipt before planning its successor. Confirmed rows survive a lost caller.
async function execute(
  store: Store,
  port: FinalPort,
  stage: Stage,
  lock: Lock,
  conditions: Precondition[],
  crash?: CrashPoint,
): Promise<Fact> {
  const serialKey = [type, stage.taskId, stage.evidenceRef, stage.step].join(":");
  const existing = store.outbox.rows().findLast((r) => r.serialKey === serialKey);
  if (existing?.status === "done") {
    const saved = fact.decode(existing.result);
    if (saved.ok) return saved.value;
    return (await port.probe(stage)) ?? unknown;
  }
  if (existing?.status === "unknown" || existing?.status === "failed") return unknown;
  if (existing?.status === "in_flight") {
    if (existing.phase !== "probe") throw Error("Finalize step still running");
    const proof = await port.probe(stage).catch(() => undefined);
    const verdict = proof?.status === "ok" ? { kind: "confirmed" as const } : { kind: "not_confirmed" as const };
    const settled = await store.commitInternal(
      internal(store, "effect.probed"),
      probeHandler(store.registry, existing.id, existing.claimEpoch, verdict),
    );
    if (!settled.ok || settled.value.status !== "done") return unknown;
    return proof ?? unknown;
  }
  const id = store.ports.ids.id("effect");
  const prepared = await store.commit(internal(store, "finalize.plan"), (ctx) => {
    if (!owns(ctx, lock)) return { reject: { code: "stale_lease_epoch", message: "Lost lease" } };
    return {
      result: {},
      supersede: [{ serialKey, reason: "resume", decider: "rule:verify.resume" }],
      effects: [
        {
          type,
          id,
          subject: stage.taskId,
          serialKey,
          dedupeKey: serialKey + ":" + lock.epoch,
          payload: stage,
          preconditions: [guard(lock), ...conditions],
        },
      ],
    };
  });
  if (!prepared.ok) throw Error(prepared.error.code);
  const epoch = await store.outbox.claim(id, lock.holder, 60000);
  if (epoch === undefined) throw Error("Claim unavailable");
  // A failed read is not evidence of drift. Leave the claim unsent so a
  // fresh owner retry can supersede it under a new lease.
  const valid = await port.check(stage);
  if (!(await store.outbox.markInFlight(id, epoch, lock.holder)).ok) throw Error("Superseded finalize step");
  crash?.(stage.step, "before");
  const result: Fact = valid
    ? await port.run(stage).catch(async () => (await port.probe(stage).catch(() => undefined)) ?? unknown)
    : { status: "changed" };
  crash?.(stage.step, "after");
  const recorded = await store.commitInternal(
    internal(store, "effect.completed"),
    resultHandler(store.registry, { outboxId: id, claimEpoch: epoch, result: { kind: "completed", value: result } }),
  );
  if (!recorded.ok || recorded.value.status !== "done") throw Error("Finalize receipt unavailable");
  return result;
}
export async function finalizeSequence(store: Store, job: FinalJob, port: FinalPort, crash?: CrashPoint) {
  const holder = store.ports.ids.next();
  const lock = await acquire(store, job.name, holder);
  if (!lock) return { status: "waiting" as const };
  let stopped = false;
  let cancel: (() => void) | undefined;
  const tick = () => {
    cancel = store.ports.scheduler.after(20000, () => {
      void renew(store, lock)
        .then((ok) => {
          if (!stopped && ok) tick();
          return ok;
        })
        .catch(() => {
          stopped = true;
        });
    });
  };
  tick();
  try {
    const { taskId, evidenceRef, tip, target } = job;
    let state: Stage = {
      taskId,
      evidenceRef,
      tip,
      target,
      step: "work",
      ...(job.pr ? { pr: job.pr } : {}),
      ...(job.archive ? { archive: job.archive } : {}),
    };
    for (const step of sequence) {
      if ((step === "cleanup") !== !!job.cleanup) continue;
      if (stopped || !(await renew(store, lock))) throw Error("Lease expired");
      state = Object.assign({}, state, { step });
      const result = await execute(store, port, state, lock, job.preconditions, crash);
      if (result.status !== "ok") return { status: result.status, stage: { ...state, ...result } };
      const { status: _status, ...patch } = result;
      state = Object.assign({}, state, patch);
    }
    return { status: "ok" as const, stage: state };
  } finally {
    stopped = true;
    cancel?.();
    await release(store, lock);
  }
}
