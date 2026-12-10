// Shared conformance suite over both fake modes and the acceptance report (task 3.1; spec
// "Acceptance metrics": 15/15 variants per mode, all refusal cases, zero unexpected writes, zero
// real-I/O calls, zero critical errors). A real adapter registers defineConformanceSuite(itsTarget).
import { afterAll, expect, test } from "bun:test";

import { isolation } from "../index.ts";
import { defineConformanceSuite, fakeTarget } from "./conformance.ts";
import { testIdentity } from "./ports.ts";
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
