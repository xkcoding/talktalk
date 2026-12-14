import { fields } from "@talktalk/protocol";

import { sameCandidate } from "../dispatch/domain/done-guard.ts";
import { fence, matches } from "../dispatch/domain/task-machine.ts";
import { decodeTask, type Location } from "../dispatch/rows.ts";
import { verificationResult, type Verifier } from "../dispatch/verification-port.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { Store } from "../store/store.ts";
import type { Handler, JsonObject } from "../store/types.ts";
import { directories, gitInputs, type Baseline } from "./inputs.ts";
import { verifyCandidate, type Execution } from "./verify.ts";

type Request = Parameters<Verifier>[1];
type Sealed = Awaited<ReturnType<typeof verifyCandidate>>;
export function publish(msg: Request, sealed: Sealed, redactor: Redactor): Handler<JsonObject> {
  return (ctx) => {
    const result = verificationResult(msg.attempt.taskId, msg.attempt.attemptId, sealed.report, redactor)(ctx);
    if ("reject" in result || result.result["ignored"]) return result;
    return { ...result, records: [...(result.records ?? []), sealed.record] };
  };
}

type Job = { controller: AbortController; sha: string; work: Promise<void> };
type Execute = (msg: Request, place: Location, repoId: string, signal: AbortSignal) => Promise<Sealed>;
export function orchestrator(store: Store, redactor: Redactor, execute: Execute) {
  const jobs = new Map<string, Job>();
  const errors: unknown[] = [];
  function start(msg: Request) {
    const { attempt, candidate } = msg;
    const old = jobs.get(attempt.attemptId);
    if (old?.sha === candidate.candidateSha && !old.controller.signal.aborted) return;
    const t = decodeTask(store.snapshot(["tasks"]).rows.find((r) => r.id === attempt.taskId));
    const c = fields.candidate.decode(t?.row.fields["candidate"]);
    if (
      !t ||
      !matches(t.a, attempt) ||
      !c.ok ||
      !sameCandidate(c.value, candidate) ||
      !(t.a.state === "verifying" || (t.a.state === "outcome_unknown" && t.row.fields["collectEvidence"]))
    )
      return;
    old?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const work = (async () => {
      await old?.work;
      signal.throwIfAborted();
      const repoId = t.row.fields["repoId"];
      if (typeof repoId !== "string") throw Error("Missing repository");
      const sealed = await execute(msg, t.place, repoId, signal);
      signal.throwIfAborted();
      const result = await store.commit(
        {
          commandId: store.ports.ids.id("cmd"),
          actor: "module:verification",
          name: "verification.result",
          args: { ...sealed.ref },
        },
        publish(msg, sealed, redactor),
      );
      if (!result.ok) throw Error(result.error.code);
    })()
      .catch((error: unknown) => {
        if (!signal.aborted) errors.push(error);
      })
      .finally(() => {
        if (jobs.get(attempt.attemptId)?.controller === controller) jobs.delete(attempt.attemptId);
      });
    jobs.set(attempt.attemptId, { sha: candidate.candidateSha, controller, work });
  }
  // Acknowledge handoff promptly. C11 serializes requests and cancels by attempt.
  const handle: Verifier = async (type, msg) => {
    if (type === "verification.requested") start(msg);
    else {
      const job = jobs.get(msg.attempt.attemptId);
      if (job?.sha === msg.candidate.candidateSha) job.controller.abort();
    }
  };
  return {
    handle,
    errors,
    async idle() {
      await Promise.all([...jobs.values()].map((j) => j.work));
      if (errors.length) throw errors[0];
    },
    async recover(reap: (place: Location) => Promise<void>) {
      const tasks = store.snapshot(["tasks"]).rows.map(decodeTask);
      const reaped = new Set<string>();
      for (const t of tasks)
        if (t && !reaped.has(t.place.gitCommonDir)) {
          try {
            await reap(t.place);
          } catch {
            // A damaged repository must not prevent independent attempts from recovering.
          }
          reaped.add(t.place.gitCommonDir);
        }
      for (const t of tasks) {
        const c = fields.candidate.decode(t?.row.fields["candidate"]);
        if (t && c.ok) start({ attempt: fence(t.a), candidate: c.value });
      }
    },
  };
}

export type VerificationSettings = Pick<Execution, "config" | "tools" | "sandbox"> & {
  control: string;
  cloneIgnored?: boolean;
  baseline: Baseline[];
  writes: string[];
  logs: string;
  free?: boolean;
};
export function verificationService(
  store: Store,
  redactor: Redactor,
  settings: (place: Location, request: Request) => VerificationSettings,
  root: string,
) {
  const execute: Execute = async (msg, place, repoId, signal) => {
    const options = settings(place, msg);
    const sha = msg.candidate.candidateSha;
    const source = await gitInputs(place, sha, root, options.baseline, options.writes, options.logs, options.free);
    const manager = directories(place, root);
    return verifyCandidate(
      {
        ...options,
        redactor,
        repoId,
        taskId: msg.attempt.taskId,
        candidate: msg.candidate,
        changeId: place.changeId,
        ports: store.ports,
        evidenceRef: store.ports.ids.id("evidence"),
        records: store.snapshot(["verification"]).records,
        checkout: () => manager.checkout(sha, options.cloneIgnored ? place : undefined),
      },
      source,
      signal,
    );
  };
  const service = orchestrator(store, redactor, execute);
  return { ...service, execute, recover: () => service.recover((place) => directories(place, root).reap()) };
}
