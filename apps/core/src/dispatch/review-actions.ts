import { errorFrom, fields, s, type AttemptId, type EvidenceId } from "@talktalk/protocol";

import type { Registry } from "../store/registry.ts";
import type { Handler, JsonObject } from "../store/types.ts";
import { interrupt } from "./cancel.ts";
import { sameCandidate, type Candidate } from "./domain/done-guard.ts";
import { fixRoundsExhausted, repair } from "./domain/fix-rounds.ts";
import { denied } from "./domain/owner-commands.ts";
import { finish, move, fence } from "./domain/task-machine.ts";
import { current, update, pastDeadline, type Current } from "./rows.ts";
import { candidateOf, repairTurn } from "./verification-port.ts";
import { fenceSchema } from "./worktree.ts";

const invalid = () => ({ reject: errorFrom("invalid_transition", "Review no longer current") });
const proof = s.object({ outcome: s.literal("pass"), candidate: fields.candidate, evidenceRef: s.id("evidence") });
export function passing(t: Current) {
  const e = proof.decode(t.row.fields["evidence"]),
    c = candidateOf(t);
  return c && e.ok && sameCandidate(c, e.value.candidate) ? e.value : undefined;
}
const incomplete = s.object({
  outcome: s.literal("infra_fail"),
  candidate: fields.candidate,
  evidenceRef: s.id("evidence"),
});
function finalEvidence(t: Current, ack = false) {
  const p = passing(t);
  if (p) return p;
  const e = incomplete.decode(t.row.fields["evidence"]),
    c = candidateOf(t);
  return (ack || t.row.fields["incompleteAccepted"] === true) && e.ok && c && sameCandidate(c, e.value.candidate)
    ? e.value
    : undefined;
}
type Action =
  | { type: "accept"; candidateSha: string; bundleDigest?: string; ackIncomplete?: boolean }
  | { type: "sendBack"; note: string }
  | { type: "discard" };
export function review(id: string, action: Action): Handler<JsonObject> {
  return (ctx) => {
    if (ctx.command.actor !== "owner") return denied();
    const t = current(ctx, id);
    if (
      !t ||
      (t.a.state !== "awaiting_review" &&
        !(t.a.state === "awaiting_merge" && t.a.reason === "ci_failed" && action.type === "sendBack"))
    )
      return invalid();
    if (action.type === "discard") return { result: {}, ...interrupt(t, move(t.a, "cancelled"), "discard", "owner") };
    if (t.row.fields["cleanupHeld"]) return invalid();
    if (action.type === "sendBack") {
      if (pastDeadline(t, ctx.nowMs)) return { reject: errorFrom("precondition_failed", "Attempt budget expired") };
      if (t.row.fields["sessionEnded"])
        return { reject: errorFrom("precondition_failed", "Session ended", { details: { reason: "session_ended" } }) };
      return { result: {}, ...repairTurn(t, repair(t.a, "sendBack", 0, true), action.note) };
    }
    const sealed = s.object({ bundleDigest: fields.digest }).decode(t.row.fields["evidence"]);
    if (sealed.ok && action.bundleDigest !== sealed.value.bundleDigest) return invalid();
    const evidence = finalEvidence(t, sealed.ok && action.ackIncomplete);
    if (!evidence || action.candidateSha !== evidence.candidate.candidateSha) return invalid();
    const { candidate, evidenceRef } = evidence,
      a = move(t.a, "finalizing");
    return {
      result: {},
      ...update(t, a, "owner", {
        incompleteAccepted: evidence.outcome === "infra_fail",
        acceptance: { by: "owner", candidate, evidenceRef },
      }),
      effects: [
        {
          type: "finalize.requested",
          subject: id,
          dedupeKey: "finalize:" + a.attemptId + ":" + a.controlVersion,
          payload: { attempt: fence(a), candidate, evidenceRef },
          preconditions: [{ kind: "attempt.current", ref: id, expected: fence(a) }],
        },
      ],
    };
  };
}

function ownerConflict(t: Current, expired: boolean) {
  const text = expired
    ? "自动修复已超时。请检查合并冲突，取消任务后重新派发。"
    : "自动修复次数已用完。请检查合并冲突，取消任务后重新派发。";
  const blocked = t.a.reason === "merge_conflict" ? t.a : move(t.a, "blocked", "merge_conflict");
  return update(t, blocked, expired ? "rule:dispatch.rebase_deadline" : "rule:dispatch.rebase_limit", {
    reviewItemsOpen: 1,
    lastProgress: text,
    text,
  });
}

const payload = s.object({ attempt: fenceSchema, candidate: fields.candidate, evidenceRef: s.id("evidence") });
export function registerFinalize(
  registry: Registry,
  request: (
    message: { attempt: ReturnType<typeof fence>; candidate: Candidate; evidenceRef: EvidenceId },
    key: string,
  ) => Promise<void>,
) {
  registry.registerEffect({ type: "finalize.requested", class: "idempotent", deadlineMs: 30000 });
  registry.registerExecutor("finalize.requested", async (e) => {
    const msg = payload.decode(e.payload);
    if (!msg.ok) throw new Error("Invalid finalize request");
    await request(msg.value, e.id);
    return { kind: "completed" };
  });
  registry.registerTimerHandler("dispatch.rebase", (ctx, timer) => {
    const t = current(ctx, timer.subject);
    if (
      !t ||
      t.a.reason !== "merge_conflict" ||
      timer.id !== (t.row.fields["rebaseTimer"] ?? "rebase:" + t.a.attemptId + ":" + t.row.version)
    )
      return {};
    if (pastDeadline(t, ctx.nowMs)) return ownerConflict(t, true);
    return repairTurn(
      t,
      repair(t.a, "rebase", t.mandate.budget.maxFixRounds, !t.row.fields["sessionEnded"]),
      "Resolve the merge conflict against the updated target, then run the checks.",
    );
  });
}
type Finalize =
  | { type: "started" | "prOpened" | "mergeConfirmed" | "cleanedUp" | "prClosed" }
  | { type: "blocked"; reason: "merge_conflict" | "remote_diverged" }
  | { type: "unknown"; reason: "archive_unconfirmed" }
  | { type: "reverifyFailed"; evidenceRef: EvidenceId };
export function finalize(id: string, attempt: AttemptId, candidate: Candidate, report: Finalize): Handler<JsonObject> {
  return (ctx) => {
    if (ctx.command.actor !== "module:verification") return denied();
    const t = current(ctx, id),
      p = t && finalEvidence(t);
    if (!t || !p || attempt !== t.a.attemptId || !sameCandidate(candidate, p.candidate)) return invalid();
    const a = t.a,
      rule = "rule:dispatch.finalize";
    if (report.type === "cleanedUp" && a.state === "done")
      return { result: {}, ...update(t, a, rule, { cleanedUp: true }) };
    if (a.state === "awaiting_merge") {
      if (report.type === "prClosed") return { result: {}, ...update(t, move(a, "failed", "pr_closed"), rule) };
      if (report.type === "started") return { result: {}, ...update(t, move(a, "finalizing"), rule) };
    }
    if (a.state !== "finalizing") return invalid();
    switch (report.type) {
      case "started":
        return { result: {}, ...update(t, a, rule, { finalizeStarted: true }) };
      case "prOpened":
        return { result: {}, ...update(t, move(a, "awaiting_merge"), rule) };
      case "blocked": {
        const conflict = report.reason === "merge_conflict";
        const expired = pastDeadline(t, ctx.nowMs);
        if (conflict && (expired || fixRoundsExhausted(a.fixRounds, t.mandate.budget.maxFixRounds)))
          return { result: {}, ...ownerConflict(t, expired) };
        const rebaseTimer = "rebase:" + attempt + ":" + (t.row.version + 1);
        return {
          result: {},
          ...update(t, move(a, "blocked", report.reason), rule, conflict ? { rebaseTimer } : {}),
          timers: conflict
            ? [
                {
                  op: "arm",
                  kind: "dispatch.rebase",
                  subject: id,
                  id: rebaseTimer,
                  dueAt: ctx.nowMs,
                },
              ]
            : [],
        };
      }
      case "unknown":
        return { result: {}, ...update(t, move(a, "outcome_unknown", report.reason), rule) };
      case "reverifyFailed":
        return {
          result: {},
          ...repairTurn(t, repair(a, "reverifyFailed", 0, false), "", {
            evidence: { candidate, evidenceRef: report.evidenceRef, outcome: "code_fail" },
          }),
        };
      case "mergeConfirmed": {
        const accepted = s
          .object({ by: s.literal("owner"), candidate: fields.candidate, evidenceRef: s.id("evidence") })
          .decode(t.row.fields["acceptance"]);
        if (
          !accepted.ok ||
          !sameCandidate(accepted.value.candidate, candidate) ||
          accepted.value.evidenceRef !== p.evidenceRef
        )
          return invalid();
        const done = finish(a, {
          current: candidate,
          evidence: p,
          incompleteAccepted: t.row.fields["incompleteAccepted"] === true,
          acceptance: accepted.value,
          merge: { by: "verification", confirmed: true, attemptId: attempt, candidate },
        });
        return { result: {}, ...update(t, done, rule, { mergeConfirmed: true }) };
      }
      default:
        return invalid();
    }
  };
}
