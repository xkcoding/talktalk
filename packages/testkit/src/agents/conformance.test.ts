// Shared conformance suite over both fake modes and the acceptance report (task 3.1; spec
// "Acceptance metrics": 15/15 variants per mode, all refusal cases, zero unexpected writes, zero
// real-I/O calls, zero critical errors). A real adapter registers defineConformanceSuite(itsTarget).
import { afterAll, expect, test } from "bun:test";

import { isolation } from "../index.ts";
import { defineConformanceSuite, fakeTarget, runConformanceCase, type ConformanceTarget } from "./conformance.ts";
import type { AgentDriver, AgentSession, InstanceConfig, OpResult, StartRequest, WriteAccepted } from "./contract.ts";
import { SCENARIOS } from "./families.ts";
import { testIdentity, VirtualScheduler } from "./ports.ts";
import { startRun } from "./scenarios.ts";
import { emit, emitRequest, script } from "./script.ts";

/** Historical workflow baselines (proposal.md); reported apart from protocol results, never as gains. */
const BASELINE = {
  "statusPolls.manualPolls": 55,
  "statusPolls.scheduledStatusCommands": 637,
  "relays.decisionRelays": 42,
};

defineConformanceSuite(fakeTarget("in-process"));
defineConformanceSuite(fakeTarget("stdio"));

/** The fake target with its driver wrapped (declared capabilities, start request) for meta-tests. */
function wrapped(
  change: { capabilities?: AgentDriver["capabilities"]; start?: (request: StartRequest) => StartRequest },
  instanceFor?: ConformanceTarget["instanceFor"],
): ConformanceTarget {
  const base = fakeTarget("in-process");
  return {
    ...base,
    ...(instanceFor === undefined ? {} : { instanceFor }),
    driverFor: (scenario, scheduler) => {
      const inner = base.driverFor(scenario, scheduler);
      return {
        kind: inner.kind,
        capabilities: change.capabilities ?? (() => inner.capabilities()),
        discover: (instance) => inner.discover(instance),
        start: (request) => inner.start(change.start?.(request) ?? request),
      };
    },
  };
}
const family = (name: string) => {
  const found = SCENARIOS.find((scenario) => scenario.family === name);
  if (found === undefined) throw new Error(name);
  return found;
};

test("the audit uses the target driver's declared capabilities, not the fake's", async () => {
  const lying = wrapped({
    capabilities: () => ({
      ...fakeTarget("stdio").driverFor(family("resume"), new VirtualScheduler()).capabilities(),
      resume: false,
    }),
  });
  const { problems } = await runConformanceCase(lying, family("resume"));
  expect(problems).toContain("audit: unsupported_emulation");
});

test("event origins are compared by value, not by reference", async () => {
  const copying = wrapped({
    start: (request) => ({
      ...request,
      onEvent: (event) => request.onEvent({ ...event, origin: { ...event.origin } }),
    }),
  });
  expect((await runConformanceCase(copying, family("lifecycle"))).problems).toEqual([]);
});

/** A vendor driver words its refusals differently. */
async function relabel(result: Promise<OpResult<WriteAccepted>>): Promise<OpResult<WriteAccepted>> {
  const settled = await result;
  return settled.ok ? settled : { ok: false, refusal: { ...settled.refusal, reason: "vendor_specific_slug" } };
}

test("a real driver's refusal reasons are open-ended: only codes are compared", async () => {
  const vendor: ConformanceTarget = {
    ...fakeTarget("in-process"),
    exactReasons: false,
    agentFailures: () => [],
    driverFor: (scenario, scheduler) => {
      const inner = fakeTarget("in-process").driverFor(scenario, scheduler);
      return {
        kind: inner.kind,
        capabilities: () => inner.capabilities(),
        discover: (instance) => inner.discover(instance),
        start: async (request) => {
          const started = await inner.start(request);
          if (!started.ok) return started;
          const session = started.value;
          const value: AgentSession = {
            identity: session.identity,
            send: (input, ctx) => relabel(session.send(input, ctx)),
            respond: (answer, ctx) => session.respond(answer, ctx),
            interrupt: (ctx) => session.interrupt(ctx),
            resume: (instruction, ctx) => session.resume(instruction, ctx),
            close: () => session.close(),
            snapshot: () => session.snapshot(),
          };
          return { ok: true, value };
        },
      };
    },
  };
  expect((await runConformanceCase(vendor, family("disconnect-after-send"))).problems).toEqual([]);
  const strict = { ...vendor, exactReasons: true };
  expect((await runConformanceCase(strict, family("disconnect-after-send"))).problems).toEqual([
    'results: ["ok","transport_lost:vendor_specific_slug"]',
  ]);
});

test("a target supplies its driver's instance configuration", async () => {
  const seen: InstanceConfig[] = [];
  const codexLike = wrapped({ start: (request) => (seen.push(request.instance), request) }, (identity) => ({
    instanceId: identity.instanceId,
    driver: "codex",
    executablePath: "/opt/homebrew/bin/codex",
  }));
  await runConformanceCase(codexLike, family("malformed-duplicate"));
  expect(seen.map((instance) => instance.driver)).toEqual(["codex"]);
});

test("INV-CONTRACT-002 request keys never collide across lanes, epochs and id types", async () => {
  const lanes = [testIdentity(), testIdentity()];
  const keys = new Set<string>();
  let probes = 0;
  for (const lane of lanes) {
    for (const connEpoch of [1, 2]) {
      const agent = script("keys", [
        emit("session/started", { sessionId: "s1" }),
        emitRequest(0, "request/approval", { itemId: "i1", action: "exec" }),
        emitRequest("0", "request/approval", { itemId: "i1", action: "exec" }),
      ]);
      const run = await startRun("in-process", agent, { identity: { ...lane, connEpoch } });
      await run.log.until((event) => event.type === "request.opened" && event.request.rpcId === "0");
      for (const event of run.log.events)
        if (event.type === "request.opened") {
          keys.add(event.requestKey);
          probes += 1;
        }
    }
  }
  expect(probes).toBe(2 * 2 * 2); // 2 lanes (each across epochs 1 and 2) x 2 id types
  expect(keys.size).toBe(probes);
});

afterAll(() => {
  console.log(
    `agent-adapters acceptance: isolation violations (real I/O) ${isolation().log.read().length}; ` +
      `historical baseline (not measured here) ${JSON.stringify(BASELINE)}`,
  );
});
