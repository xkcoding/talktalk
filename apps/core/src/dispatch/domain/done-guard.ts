import { errorFrom, fields, s, isIdOf, type AttemptId, type EvidenceId, type Infer } from "@talktalk/protocol";

export type Candidate = Infer<typeof fields.candidate>;
export type Evidence = {
  candidate: Candidate;
  evidenceRef: EvidenceId;
  outcome: "pass" | "code_fail" | "infra_fail" | "unclear";
};
const binding = { candidate: fields.candidate, evidenceRef: s.id("evidence") };
const owner = s.object({ by: s.literal("owner"), ...binding });
export const acceptanceSchema = s.union("by", [
  owner,
  s.object({ by: s.literal("rule:verification.target-moved"), original: owner, ...binding }),
]);
export type Completion = {
  current: Candidate;
  incompleteAccepted?: boolean;
  evidence?: Evidence;
  acceptance?: Infer<typeof acceptanceSchema>;
  merge?: { by: "verification"; attemptId: AttemptId; candidate: Candidate; confirmed: boolean };
};

export function sameCandidate(a: Candidate, b: Candidate): boolean {
  return (
    a.candidateSha === b.candidateSha &&
    a.headSha === b.headSha &&
    a.targetSha === b.targetSha &&
    a.dirtyDigest === b.dirtyDigest
  );
}

export function canFinish(
  attemptId: AttemptId,
  { current, evidence, acceptance, merge, incompleteAccepted }: Completion,
): boolean {
  return (
    fields.candidate.decode(current).ok &&
    (evidence?.outcome === "pass" || (evidence?.outcome === "infra_fail" && incompleteAccepted === true)) &&
    isIdOf("evidence", evidence.evidenceRef) &&
    sameCandidate(evidence.candidate, current) &&
    (acceptance?.by === "owner" ||
      (acceptance?.by === "rule:verification.target-moved" &&
        evidence.outcome === "pass" &&
        owner.decode(acceptance.original).ok &&
        acceptance.original.evidenceRef !== evidence.evidenceRef &&
        acceptance.original.candidate.targetSha !== current.targetSha)) &&
    acceptance.evidenceRef === evidence.evidenceRef &&
    sameCandidate(acceptance.candidate, current) &&
    merge?.by === "verification" &&
    merge.confirmed &&
    merge.attemptId === attemptId &&
    sameCandidate(merge.candidate, current)
  );
}

export const refuseMarkDone = () =>
  errorFrom("invalid_transition", "Change tasks require confirmed merge", {
    details: { reason: "done_requires_merge" },
  });
