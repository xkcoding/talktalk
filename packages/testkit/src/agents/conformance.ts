// The shared conformance suite as a reusable entry point: a real AgentDriver (adapter-codex, the
// ACP adapter) runs it by supplying a target, without editing the harness. Each family's agent
// side comes from the target (the fake: its script; a real adapter: its replay fixture).
import { afterAll, describe, expect, test } from "bun:test";

import { isolation } from "../index.ts";
import { auditRun, type AuditInput } from "./audit.ts";
import {
  EVENT_TYPES,
  REFUSAL_CODES,
  type AgentDriver,
  type AgentSession,
  type InstanceConfig,
  type SessionIdentity,
} from "./contract.ts";
import { IDENTITY_SCENARIOS } from "./families-identity.ts";
import { outcome, REFUSAL_SCENARIOS, SCENARIOS, type Scenario } from "./families.ts";
import { RecordingWritePort, testIdentity, VirtualScheduler } from "./ports.ts";
import { startWith, type Run } from "./scenarios.ts";
import { FakeDriver, FakeSession, FAKE_CAPABILITIES, FAKE_CAPABILITY_METHODS, type FakeMode } from "./session.ts";

export interface ConformanceTarget {
  readonly name: string;
  /** A driver whose agent side plays `scenario` (honouring its declared capabilities). */
  driverFor(scenario: Scenario, scheduler: VirtualScheduler): AgentDriver;
  /** The dialect's wire methods per optional capability, for the emulation audit. */
  readonly capabilityMethods: AuditInput["capabilityMethods"];
  /** Agent-side failures the target's harness observed (unexpected client lines, unfinished script). */
  agentFailures(run: Run<AgentSession>): readonly unknown[];
  /** Compare refusal reason slugs too (default false: reasons are open-ended, only codes count). */
  readonly exactReasons?: boolean;
  /** The driver's instance configuration for a session (default: the fake test instance). */
  instanceFor?(identity: SessionIdentity): InstanceConfig;
}

export function fakeTarget(mode: FakeMode): ConformanceTarget {
  return {
    name: `fake ${mode}`,
    driverFor: (scenario, scheduler) =>
      new FakeDriver({
        mode,
        scheduler,
        script: scenario.script,
        capabilities: scenario.capabilities ?? FAKE_CAPABILITIES,
      }),
    capabilityMethods: FAKE_CAPABILITY_METHODS,
    exactReasons: true,
    agentFailures: (run) => (run.session instanceof FakeSession ? run.session.failures : ["not a fake session"]),
  };
}

export interface ConformanceReport {
  passed: number;
  total: number;
  readonly variants: Set<string>;
  readonly refusals: Set<string>;
}

/** Every way one case differs from its family's expectations; empty means the case passed. */
export async function runConformanceCase(
  target: ConformanceTarget,
  scenario: Scenario,
): Promise<{ readonly run: Run<AgentSession>; readonly problems: readonly string[] }> {
  const scheduler = new VirtualScheduler();
  const identity = testIdentity({ connEpoch: scenario.connEpoch ?? 1 });
  const driver = target.driverFor(scenario, scheduler);
  const instance = target.instanceFor?.(identity);
  const writes = new RecordingWritePort();
  for (const result of scenario.writeOutcomes ?? []) writes.queue(result);
  const run = await startWith(driver, { scheduler, identity, writes, ...(instance === undefined ? {} : { instance }) });
  await scenario.drive(run);
  const problems: string[] = [];
  const differs = (what: string, actual: unknown, expected: unknown) => {
    if (!Bun.deepEquals(actual, expected, true)) problems.push(`${what}: ${JSON.stringify(actual)}`);
  };
  differs("event types", run.log.types(), [...scenario.expect.types]);
  const shown = (result: string) => (target.exactReasons === true ? result : (result.split(":")[0] ?? result));
  differs("results", run.results.map(outcome).map(shown), scenario.expect.results.map(shown));
  differs("written", run.writes.writes.length, scenario.expect.written);
  differs("agent failures", target.agentFailures(run), []);
  if (!run.log.events.every((event) => Bun.deepEquals(event.origin, identity, true)))
    problems.push("event origin differs from the session");
  const audit = auditRun({
    identity,
    capabilities: driver.capabilities(),
    capabilityMethods: target.capabilityMethods,
    events: run.log.events,
    writes: run.writes.attempts,
    violations: isolation().log.read(),
  });
  problems.push(...audit.map((finding) => `audit: ${finding}`), ...(scenario.check?.(run) ?? []));
  return { run, problems };
}

/** Registers the suite for `target`; afterAll asserts 15/15 variants and every refusal code. */
export function defineConformanceSuite(target: ConformanceTarget): ConformanceReport {
  const report: ConformanceReport = { passed: 0, total: 0, variants: new Set(), refusals: new Set() };
  describe(`conformance: ${target.name}`, () => {
    test.each(
      [...SCENARIOS, ...REFUSAL_SCENARIOS, ...IDENTITY_SCENARIOS].map(
        (scenario) => [scenario.family, scenario] as const,
      ),
    )("INV-FAKEAGENT-001 %s: expected events, results and writes; no critical error", async (_family, scenario) => {
      report.total += 1;
      const { run, problems } = await runConformanceCase(target, scenario);
      expect(problems).toEqual([]);
      for (const type of run.log.types()) report.variants.add(type);
      if (scenario.refusal !== undefined) report.refusals.add(scenario.refusal);
      report.passed += 1;
    });
  });
  afterAll(() => {
    console.log(
      `agent-adapters conformance (${target.name}): cases ${report.passed}/${report.total}, ` +
        `event variants ${report.variants.size}/${EVENT_TYPES.length}, ` +
        `refusal codes ${report.refusals.size}/${REFUSAL_CODES.length}`,
    );
    if (report.total === 0) return; // filtered run
    expect(report.passed).toBe(report.total);
    expect([...report.variants].toSorted()).toEqual([...EVENT_TYPES].toSorted());
    expect([...report.refusals].toSorted()).toEqual([...REFUSAL_CODES].toSorted());
  });
  return report;
}
