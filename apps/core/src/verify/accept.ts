import { fields, s, errorFrom, type TaskId } from "@talktalk/protocol";

import { sameCandidate } from "../dispatch/domain/done-guard.ts";
import { review } from "../dispatch/review-actions.ts";
import { current } from "../dispatch/rows.ts";
import { candidateOf } from "../dispatch/verification-port.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { Handler, JsonObject } from "../store/types.ts";

export type Accept = { taskId: TaskId; candidateSha: string; confirmedItemIds: readonly string[] };
const proof = s.object({ candidate: fields.candidate, evidenceRef: s.id("evidence"), bundleDigest: fields.digest });
const strings = s.array(s.string({ min: 1, max: 256 }), { max: 100000 });
export const sealIndex = s.object({
  taskId: s.id("task"),
  candidate: fields.candidate,
  evidenceRef: s.id("evidence"),
  digest: fields.digest,
  flags: strings,
  unchecked: strings,
  incomplete: s.boolean(),
});

export function accept({ taskId, candidateSha, confirmedItemIds }: Accept, checkedDigest: string): Handler<JsonObject> {
  return (ctx) => {
    if (ctx.command.actor !== "owner") return { reject: errorFrom("not_permitted", "Owner required") };
    const t = current(ctx, taskId),
      candidate = t && candidateOf(t);
    const p = proof.decode(t?.row.fields["evidence"]);
    const index = sealIndex.decode(p.ok ? ctx.record("evidence.bundle", p.value.evidenceRef)?.fields : null);
    if (
      !t ||
      !candidate ||
      candidate.candidateSha !== candidateSha ||
      !p.ok ||
      !index.ok ||
      !sameCandidate(p.value.candidate, candidate) ||
      !sameCandidate(index.value.candidate, candidate) ||
      index.value.taskId !== taskId ||
      index.value.digest !== p.value.bundleDigest ||
      index.value.digest !== checkedDigest ||
      index.value.evidenceRef !== p.value.evidenceRef
    ) {
      return {
        reject: errorFrom("precondition_failed", "Review candidate changed", {
          details: { reason: "stale_candidate", expectedSha: candidate?.candidateSha ?? null },
        }),
      };
    }
    const { flags, unchecked, incomplete, digest } = index.value;
    const required = new Set(flags);
    if (incomplete) required.add("verification_incomplete");
    const missing = [...required].filter((id) => !confirmedItemIds.includes(id));
    if (missing.length)
      return {
        reject: errorFrom("precondition_failed", "Confirm review flags", {
          details: { reason: "checklist_incomplete", missing },
        }),
      };
    const result = review(taskId, { type: "accept", candidateSha, bundleDigest: digest, ackIncomplete: incomplete })(
      ctx,
    );
    if ("reject" in result) return result;
    return {
      ...result,
      audit: [
        ...(result.audit ?? []),
        {
          entity: "task",
          id: taskId,
          decider: "owner",
          reason: "task.accept",
          refs: { candidateSha, digest, confirmedItemIds: [...required], unchecked },
        },
      ],
    };
  };
}
export function sendBack(taskId: TaskId, note: string, redactor: Redactor) {
  return review(taskId, { type: "sendBack", note: redactor.text(note) });
}
