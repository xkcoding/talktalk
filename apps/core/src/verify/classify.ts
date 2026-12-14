import type { EvidenceId } from "@talktalk/protocol";

import type { Candidate, Evidence } from "../dispatch/domain/done-guard.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { Result } from "./runner.ts";

type Outcome = Evidence["outcome"];
export function classify(results: Result[]): Outcome {
  if (!results.some((r) => r.phase === "check")) return "infra_fail";
  if (results.some((r) => r.infrastructure || (r.phase === "prepare" && (r.exit !== 0 || r.timedOut))))
    return "infra_fail";
  if (results.some((r) => r.timedOut || r.exit === null)) return "code_fail";
  if (results.some((r) => !Number.isInteger(r.exit) || Number(r.exit) < 0)) return "unclear";
  return results.some((r) => r.exit !== 0) ? "code_fail" : "pass";
}
export async function attempts(run: () => Promise<Result[]>) {
  const history: Result[][] = [];
  for (;;) {
    const results = await run();
    history.push(results);
    const outcome = classify(results);
    if (outcome !== "infra_fail" || history.length === 3 || !results.length)
      return { history, results, outcome, incomplete: outcome === "infra_fail" };
  }
}
export type Verdict = Awaited<ReturnType<typeof attempts>>;
export function denialCount(verdict: Verdict) {
  return verdict.history.reduce((count, run) => run.reduce((sum, result) => sum + result.denials, count), 0);
}
export function report(
  candidate: Candidate,
  evidenceRef: EvidenceId,
  verdict: Verdict,
  ids: ReadonlyMap<string, string[]>,
  redactor: Redactor,
) {
  const { outcome, incomplete, results } = verdict;
  const failed = results.filter((r) => r.exit !== 0 || r.timedOut);
  const taskIds = [...new Set(failed.flatMap((r) => ids.get(r.command) ?? []))];
  const count = denialCount(verdict);
  const summary = [
    ...(count ? ["sandbox_denials=" + count] : []),
    ...failed.map((r) => [...(ids.get(r.command) ?? ["default"]), redactor.text(r.output).slice(-2048)].join(" ")),
  ].join("\n");
  return {
    candidate,
    evidenceRef,
    outcome,
    incomplete,
    ...(outcome === "code_fail" ? { failureClass: "tests", taskIds, summary } : {}),
  };
}
