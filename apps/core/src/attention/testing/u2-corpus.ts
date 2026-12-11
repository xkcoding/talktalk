import baseline from "../../../../../scripts/baseline/out/baseline.json";

// SYNTHETIC corpus, derived from committed aggregates only (owner authorized 2026-12-11).
// No original messages, private details, real paths, credentials or agent sessions are read.
// Repository counts and notice-delay summaries match U2 exactly. Individual text, ordering,
// cross-category correlations and delay values between quantiles are invented, not reconstructed.
// Action weights cover 31 questions/grants, not just U2's 27: largest-remainder allocation below
// gives representative category coverage without claiming a historical U2 category breakdown.
export type U2Event = "ask" | "repeat_signal" | "coordinator_event" | "owner_answer" | "repeat_answer" | "deliver";
export interface U2Transcript {
  readonly id: string;
  readonly repo: string;
  readonly actionClass: string;
  readonly lane: string;
  readonly changeId: string;
  readonly agent: string;
  readonly entity: "approval" | "question";
  readonly text: string;
  readonly baselineEventsToNotice: number | null;
  readonly events: readonly U2Event[];
}

const count = baseline.evalInventory.U2.answeredLaneQuestions;
function allocate(weights: readonly [string, number][], size: number) {
  const totalWeight = weights.reduce((sum, [, weight]) => sum + weight, 0);
  const allocations = weights.map(([category, weight]) => ({
    category,
    count: Math.floor((weight * size) / totalWeight),
    remainder: (weight * size) % totalWeight,
  }));
  const remainder = size - allocations.reduce((sum, entry) => sum + entry.count, 0);
  for (const entry of allocations
    .toSorted((a, b) => b.remainder - a.remainder || a.category.localeCompare(b.category))
    .slice(0, remainder))
    entry.count += 1;
  return allocations;
}
const allocations = allocate(Object.entries(baseline.repeatedQuestions.byActionClass), count);
const categories = allocations.flatMap((entry) => Array.from({ length: entry.count }, () => entry.category));
// Assign the 16 synthetic lanes to repository buckets proportionally: 3/1/9/3. The aggregate
// does not supply this cross-tabulation; each invented lane stays within one repository.
const laneCounts = new Map(
  allocate(Object.entries(baseline.evalInventory.U2.byRepo), baseline.relays.lanesWithAQuestion).map((entry) => [
    entry.category,
    entry.count,
  ]),
);
// One possible 26-value distribution: seven zeros, nearest-rank median 2, p90 6, maximum 9.
// The unmapped repository's 27th value is null, not an invented zero or delay measurement.
const delays = [0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 4, 4, 6, 6, 8, 9];
let measured = 0;
export const u2Transcripts: readonly U2Transcript[] = Object.entries(baseline.evalInventory.U2.byRepo)
  .flatMap(([repo, n]) => Array.from({ length: n }, (_, withinRepo) => ({ repo, withinRepo })))
  .map(({ repo, withinRepo }, index) => {
    const actionClass = categories[index];
    const delay = repo === "unmapped" ? null : delays[measured++];
    if (!actionClass || delay === undefined) throw new Error("Synthetic U2 aggregates need updating");
    return {
      id: `synthetic-u2-${index + 1}`,
      repo,
      actionClass,
      lane: `synthetic-lane-${repo}-${(withinRepo % (laneCounts.get(repo) ?? 1)) + 1}`,
      changeId: `synthetic-change-${repo}`,
      agent: "Synthetic Codex",
      // Seven lane-question authorizations; all other cases use question.pending. This assignment
      // to particular repositories/categories is invented, not an inferred cross-tabulation.
      entity: index < baseline.authorizations.bySource.laneQuestion ? "approval" : "question",
      text: `Synthetic ${actionClass} decision ${index + 1}: continue the fake operation?`,
      baselineEventsToNotice: delay,
      events: [
        "ask",
        "repeat_signal",
        ...Array.from({ length: delay ?? 0 }, (): U2Event => "coordinator_event"),
        "owner_answer",
        "repeat_answer",
        "deliver",
      ],
    };
  });
