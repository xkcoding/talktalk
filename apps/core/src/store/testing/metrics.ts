// Acceptance metrics (spec "Acceptance metrics"). The heavy suites are deterministic (fixed seeds),
// so each runs once per test process and its counts are shared by the per-task tests and the
// acceptance report.
import { seeds } from "../../kernel/interleave.ts";
import { forcedBusyCommits, type BusyReport } from "./busy.ts";
import { crashModel, type CrashModelReport } from "./crash-model.ts";
import { faultInjection, type FaultReport } from "./faults.ts";
import { fixtureRegistry } from "./fixture.ts";
import { claimFencing, sendGate, type ClaimReport, type GateReport } from "./properties.ts";
import { runSchemaFixture, schemaFixtures, type FixtureResult } from "./schema-fixtures.ts";

/** Compute once per process; later calls share the result. */
function memo<T>(compute: () => Promise<T>): () => Promise<T> {
  let result: Promise<T> | undefined;
  return () => (result ??= compute());
}

export const CRASH_RUNS = 1_000;
export const CLAIM_SEQUENCES = 10_000;
export const BUSY_COMMITS = 1_000;
export const GATE_SEQUENCES = 300;

export const metrics = {
  faultsInProcess: memo<FaultReport>(() => faultInjection("throw")),
  faultsSigkill: memo<FaultReport>(() => faultInjection("sigkill")),
  crashModel: memo<CrashModelReport>(() => crashModel(seeds(CRASH_RUNS))),
  claimFencing: memo<ClaimReport>(() => claimFencing(CLAIM_SEQUENCES)),
  sendGate: memo<GateReport>(() => sendGate(GATE_SEQUENCES)),
  busy: memo<BusyReport>(() => forcedBusyCommits(BUSY_COMMITS)),
  fixtures: memo<FixtureResult[]>(async () =>
    schemaFixtures().map((file) => runSchemaFixture(file, fixtureRegistry().registry)),
  ),
};

export interface MetricLine {
  readonly metric: string;
  readonly count: number;
  readonly target: string;
  readonly ok: boolean;
}

const percent = (part: number, whole: number): number => (whole === 0 ? 0 : Math.floor((100 * part) / whole));

const line = (metric: string, count: number, target: string, ok: boolean): MetricLine => ({
  metric,
  count,
  target,
  ok,
});

/** Every count of the "Acceptance metrics" requirement with its target. */
export async function acceptanceLines(): Promise<MetricLine[]> {
  const thrown = await metrics.faultsInProcess();
  const killed = await metrics.faultsSigkill();
  const crash = await metrics.crashModel();
  const claims = await metrics.claimFencing();
  const gate = await metrics.sendGate();
  const busy = await metrics.busy();
  const fixtures = await metrics.fixtures();
  const fixtureRows = fixtures.reduce((sum, result) => sum + result.rows, 0);
  const preserved = fixtures.reduce((sum, result) => sum + result.preserved, 0);
  return [
    line(
      "fault points (in-process + SIGKILL)",
      thrown.points + killed.points,
      ">= 1 per statement",
      thrown.points > 1 && killed.points === thrown.points,
    ),
    line(
      "partial commits",
      thrown.partialCommits + killed.partialCommits,
      "0",
      thrown.partialCommits + killed.partialCommits === 0 && killed.notKilled === 0,
    ),
    line("seeded crash-and-restart runs", crash.runs, `>= ${CRASH_RUNS}`, crash.runs >= CRASH_RUNS),
    line("once re-executions", crash.onceReexecutions, "0", crash.onceReexecutions === 0),
    line("lost pending effects", crash.lostPending, "0", crash.lostPending === 0),
    line(
      "crashed once rows not unknown or resolved",
      crash.unresolvedCrashedOnce,
      "0",
      crash.unresolvedCrashedOnce === 0,
    ),
    line(
      "claim / lease-expiry / result sequences",
      claims.sequences,
      `>= ${CLAIM_SEQUENCES}`,
      claims.sequences >= CLAIM_SEQUENCES,
    ),
    line("double claims", claims.doubleClaims, "0", claims.doubleClaims === 0),
    line("accepted stale-epoch results", claims.staleAccepted, "0", claims.staleAccepted === 0),
    line(
      "rows with a changed precondition superseded (%)",
      percent(gate.changedSuperseded, gate.changed),
      "100",
      gate.changed > 0 && gate.changedSuperseded === gate.changed,
    ),
    line("executor calls for changed-precondition rows", gate.changedExecuted, "0", gate.changedExecuted === 0),
    line("forced-busy commits", busy.commits, `>= ${BUSY_COMMITS}`, busy.commits >= BUSY_COMMITS),
    line(
      "forced-busy commits exactly once (%)",
      percent(busy.exactlyOnce, busy.commits),
      "100",
      busy.exactlyOnce === busy.commits,
    ),
    line("released schema fixtures", fixtures.length, ">= 1", fixtures.length >= 1),
    line(
      "fixture rows preserved (%)",
      percent(preserved, fixtureRows),
      "100",
      fixtureRows > 0 && preserved === fixtureRows,
    ),
  ];
}

export function formatLines(lines: readonly MetricLine[]): string {
  const width = Math.max(...lines.map((entry) => entry.metric.length));
  return lines
    .map(
      (entry) =>
        `${entry.ok ? "ok  " : "MISS"}  ${entry.metric.padEnd(width)}  ${String(entry.count).padStart(6)}  target ${entry.target}`,
    )
    .join("\n");
}
