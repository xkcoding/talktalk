import { fields, s, errorFrom, type AttemptId } from "@talktalk/protocol";

import type { Redactor } from "../secrets/redaction.ts";
import type { Registry } from "../store/registry.ts";
import type { Store } from "../store/store.ts";
import type { Command, Handler, JsonObject, Writes, EffectSpec, FieldPatch } from "../store/types.ts";
import { timeout } from "./budget.ts";
import { makeCandidate } from "./candidate.ts";
import { digest } from "./digest.ts";
import { sameCandidate, type Candidate, type Evidence } from "./domain/done-guard.ts";
import { repair } from "./domain/fix-rounds.ts";
import { move, matches, fence } from "./domain/task-machine.ts";
import { laneIdentity, alternatesWarning, gitFailure } from "./git-identity.ts";
import { enqueueAgentSend } from "./outbound.ts";
import { available, registerSampling, trigger } from "./quiescence.ts";
import { decodeTask, current, pastDeadline, update, type Current } from "./rows.ts";
import { fenceSchema } from "./worktree.ts";

const rule = "rule:dispatch.verification";
export function candidateOf(t: Current) {
  const c = fields.candidate.decode(t.row.fields["candidate"]);
  return c.ok ? c.value : undefined;
}
const contact = s.object({ attempt: fenceSchema, candidate: fields.candidate });
type Contact = { attempt: ReturnType<typeof fence>; candidate: Candidate };
export type Verifier = (
  type: "verification.requested" | "verification.cancel",
  message: Contact,
  id: string,
) => Promise<void>;
function request(t: Current, candidate: Candidate, cancel = false): EffectSpec {
  const type = cancel ? "verification.cancel" : "verification.requested";
  const { a } = t;
  return {
    type,
    subject: a.taskId,
    serialKey: "verify:" + a.attemptId,
    dedupeKey: [type, a.attemptId, t.row.version].join(":"),
    payload: { attempt: fence(a), candidate },
    preconditions: cancel
      ? []
      : [
          { kind: "attempt.current", ref: a.taskId, expected: fence(a) },
          { kind: "dispatch.candidate", ref: a.taskId, expected: candidate },
        ],
  };
}
export function handoff(t: Current, candidate: Candidate): Writes {
  const old = candidateOf(t);
  if (old?.candidateSha === candidate.candidateSha || !available(t)) return {};
  const a = t.a.state === "running" ? move(t.a, "verifying") : t.a;
  const changed = update(t, a, rule, { candidate, evidence: undefined, acceptance: undefined, sample: undefined });
  return {
    ...changed,
    records: [
      ...(changed.records ?? []),
      {
        op: "insert",
        id: a.attemptId + ":" + t.row.version,
        kind: "dispatch.candidate",
        fields: { ...candidate, attemptId: a.attemptId },
        decider: rule,
      },
    ],
    effects: [...(old && t.a.state === "verifying" ? [request(t, old, true)] : []), request({ ...t, a }, candidate)],
  };
}

export function registerVerification(registry: Registry, verify: Verifier, interval = 1000) {
  registry.registerPrecondition("dispatch.candidate", (ctx, id, expected) => {
    const t = current(ctx, id),
      old = t && candidateOf(t),
      c = fields.candidate.decode(expected);
    return old && c.ok && sameCandidate(old, c.value) ? { ok: true } : { ok: false, detail: "stale candidate" };
  });
  for (const type of ["verification.requested", "verification.cancel"] as const) {
    registry.registerEffect({ type, class: "idempotent", deadlineMs: 30000 });
    registry.registerExecutor(type, async (e) => {
      const parsed = contact.decode(e.payload);
      if (!parsed.ok) throw new Error("Invalid verification request");
      await verify(type, parsed.value, e.id);
      return { kind: "completed" };
    });
  }
  const type = "dispatch.candidate";
  registerSampling(
    registry,
    (ctx, t, sample) => {
      const old = candidateOf(t);
      if (t.a.state === "verifying" && old?.headSha === sample.headSha && old.dirtyDigest === sample.dirtyDigest)
        return trigger(t, "", ctx.nowMs + interval);
      return {
        effects: [
          {
            type,
            subject: t.a.taskId,
            dedupeKey: type + ":" + t.a.attemptId + ":" + t.row.version,
            payload: {
              ...fence(t.a),
              ...sample,
              lane: t.place,
              targetBranch: t.place.targetBranch,
              n: t.row.version,
            },
            preconditions: [{ kind: "attempt.current", ref: t.a.taskId, expected: fence(t.a) }],
          },
        ],
      };
    },
    interval,
  );
  registry.registerEffect({
    type,
    class: "idempotent",
    deadlineMs: 120000,
    onResult(ctx, row, result) {
      const t = row.subject && current(ctx, row.subject),
        proof = fenceSchema.decode(row.payload);
      if (!t || !proof.ok || !matches(t.a, proof.value) || !available(t)) return {};
      const c = fields.candidate.decode(result.kind === "completed" ? result.value : null);
      return c.ok
        ? { ...handoff(t, c.value), ...(t.a.state === "outcome_unknown" ? {} : trigger(t, "", ctx.nowMs + interval)) }
        : {
            ...update(t, t.a, rule, {
              sample: undefined,
              trace: "candidate unavailable",
              ...(result.kind === "failed" && result.error === alternatesWarning
                ? { lastProgress: alternatesWarning }
                : {}),
            }),
            ...trigger(t, "", ctx.nowMs + interval),
          };
    },
  });
  registry.registerExecutor(type, async (e) => {
    const x = s
      .object({
        lane: laneIdentity,
        n: s.int({ min: 1 }),
        attemptId: s.id("attempt"),
        targetBranch: s.string({ min: 1, max: 255 }),
        headSha: fields.sha,
        dirtyDigest: fields.digest,
      })
      .decode(e.payload);
    if (!x.ok) throw new Error("Invalid candidate request");
    const { lane, n, attemptId, targetBranch, headSha, dirtyDigest } = x.value;
    try {
      return {
        kind: "completed",
        value: await makeCandidate(lane, attemptId, n, targetBranch, { headSha, dirtyDigest }),
      };
    } catch (error) {
      return { kind: "failed", error: gitFailure(error, "candidate unavailable") };
    }
  });
}
export function repairTurn(
  t: Current,
  decision: ReturnType<typeof repair>,
  text: string,
  extra: FieldPatch = {},
): Writes {
  const { attempt: a, turn, decider } = decision;
  if (!turn) return update(t, a, decider, extra);
  const turns = t.row.fields["turns"] ?? 1;
  if (typeof turns !== "number" || turns >= t.mandate.budget.maxTurns) return timeout(t, "maxTurns", extra);
  const patch = {
    turns: turns + 1,
    ...extra,
    turnPending: true,
    turnComplete: false,
    ready: false,
    sample: undefined,
    candidate: undefined,
    acceptance: undefined,
  };
  return {
    ...update(t, a, decider, patch),
    effects: [enqueueAgentSend({ ...t, a }, "turn", { key: turn + ":" + t.row.version, text })],
  };
}

type Report = Evidence & {
  bundleDigest?: string;
  free?: boolean;
  incomplete?: boolean;
  inputsUnavailable?: boolean;
  failureClass?: string;
  summary?: string;
};
export function verificationResult(
  id: string,
  attempt: AttemptId,
  report: Report,
  redactor: Redactor,
): Handler<JsonObject> {
  return (ctx) => {
    if (ctx.command.actor !== "module:verification") return { reject: errorFrom("not_permitted", "Verifier required") };
    const t = current(ctx, id),
      c = t && candidateOf(t);
    if (
      !t ||
      t.a.attemptId !== attempt ||
      !c ||
      !sameCandidate(c, report.candidate) ||
      !["verifying", "outcome_unknown"].includes(t.a.state)
    )
      return { result: { ignored: true }, audit: [{ entity: "task", id, decider: rule, reason: "stale_candidate" }] };
    const { candidate, evidenceRef, outcome } = report;
    const evidence = {
      candidate,
      evidenceRef,
      outcome,
      ...(report.bundleDigest ? { bundleDigest: report.bundleDigest } : {}),
    };
    if (t.a.state === "outcome_unknown")
      return { result: {}, ...update(t, t.a, rule, { evidence, collectEvidence: false }) };
    if (report.free) return { result: {}, ...update(t, move(t.a, "awaiting_review"), rule, { evidence }) };
    if (
      outcome === "code_fail" &&
      (!report.failureClass || ["tests", "lint", "typecheck", "code"].includes(report.failureClass))
    ) {
      const d = repair(t.a, "code_fail", t.mandate.budget.maxFixRounds, !t.row.fields["sessionEnded"]);
      return {
        result: {},
        ...repairTurn(t, d, "Fix the failing checks. " + evidenceRef + " " + redactor.text(report.summary ?? ""), {
          evidence,
        }),
      };
    }
    const next =
      outcome === "pass" || (outcome === "infra_fail" && report.incomplete)
        ? move(t.a, "awaiting_review")
        : outcome === "infra_fail"
          ? t.a
          : move(t.a, "outcome_unknown", "verify_unclear");
    return {
      result: {},
      ...update(t, next, rule, {
        evidence,
        ...(report.inputsUnavailable
          ? { text: "验证输入读取失败或超出限制，未能完成验证。请检查候选版本和仓库。" }
          : {}),
      }),
    };
  };
}

// Run outside the writer, then compare against the persisted tuple again inside the command.
export async function recheckCandidate(store: Store, command: Command, id: string, attempt: AttemptId, c: Candidate) {
  const lane =
    command.actor === "module:verification"
      ? decodeTask(store.snapshot(["tasks"]).rows.find((row) => row.id === id))?.place
      : undefined;
  const actual = lane && (await digest(lane));
  return store.commit<JsonObject>(command, (ctx) => {
    if (ctx.command.actor !== "module:verification") return { reject: errorFrom("not_permitted", "Verifier required") };
    const t = current(ctx, id),
      old = t && candidateOf(t);
    if (
      !t ||
      t.a.attemptId !== attempt ||
      !lane ||
      !actual ||
      t.place.worktreePath !== lane.worktreePath ||
      t.place.branch !== lane.branch ||
      t.place.alternatesDigest !== lane.alternatesDigest ||
      t.place.gitCommonDir !== lane.gitCommonDir ||
      t.place.worktreeAdminDir !== lane.worktreeAdminDir ||
      !old ||
      !sameCandidate(old, c) ||
      !["verifying", "awaiting_review", "finalizing"].includes(t.a.state)
    )
      return { result: { valid: false } };
    if (actual.headSha === c.headSha && actual.dirtyDigest === c.dirtyDigest) return { result: { valid: true } };
    if (pastDeadline(t, ctx.nowMs))
      return {
        result: { valid: false },
        ...timeout(t, "wallClock", { candidate: undefined, evidence: undefined, acceptance: undefined }),
      };
    const a = t.a.state === "verifying" ? t.a : move(t.a, "verifying");
    return {
      result: { valid: false },
      ...update(t, a, rule, { candidate: undefined, evidence: undefined, acceptance: undefined, sample: undefined }),
      ...trigger(t, ""),
      effects: t.a.state === "verifying" ? [request(t, c, true)] : [],
    };
  });
}
