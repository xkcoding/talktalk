import { tid } from "../authz/testing/builders.ts";
import { Redactor } from "../secrets/redaction.ts";
import type { Writes } from "../store/types.ts";
import { active } from "./active-fixture.ts";
import type { Evidence } from "./domain/done-guard.ts";
import { current, update, type Current } from "./rows.ts";
import { handoff, registerVerification, verificationResult } from "./verification-port.ts";

export const sampleCandidate = {
  headSha: "a".repeat(40),
  candidateSha: "b".repeat(40),
  targetSha: "c".repeat(40),
  dirtyDigest: "sha256:" + "d".repeat(64),
};
export async function verifying(repo?: string, c = sampleCandidate) {
  const f = await active(undefined, repo);
  const { store, registry, command, a } = f;
  const calls: string[] = [];
  registerVerification(registry, async (type, msg) => {
    calls.push(type + ":" + msg.candidate.candidateSha);
  });
  const commit = async (fn: (t: Current) => Writes) => {
    const r = await store.commit(command("fixture"), (ctx) => {
      const t = current(ctx, a.taskId);
      if (!t) throw new Error("missing");
      return { result: {}, ...fn(t) };
    });
    if (!r.ok) throw new Error(r.error.message);
  };
  await commit((t) => update(t, t.a, "fixture", { turnComplete: true }));
  await commit((t) => handoff(t, c));
  const report = (outcome: Evidence["outcome"], candidate = c) =>
    store.commit(
      command("verification.result", "module:verification"),
      verificationResult(
        a.taskId,
        a.attemptId,
        { candidate, outcome, evidenceRef: tid("evidence", 1) },
        new Redactor(),
      ),
    );
  return { ...f, commit, report, calls };
}
