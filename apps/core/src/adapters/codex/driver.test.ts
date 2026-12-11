import { expect, test } from "bun:test";

import { effectContext, testIdentity } from "../../../../../packages/testkit/src/agents/ports.ts";
import { driverFixture } from "./driver-fixture.test.ts";
import { CodexPolicy } from "./policy.ts";
import { recoveryFixture } from "./recovery-fixture.test.ts";

test("INV-ADAPTER-002: untested readiness fences thread creation and turns", async () => {
  const h = await recoveryFixture(testIdentity(), undefined, true, "untested");
  const pending = h.lifecycle.start(effectContext(h.identity));
  const outcome = await Promise.race([h.waitWrites(3).then(() => "thread-written"), pending.then(() => "refused")]);
  h.transport.close();
  expect(outcome).toBe("refused");
  expect((await pending).ok).toBe(false);
  expect(h.lifecycle.workReady).toBe(false);
  expect((await h.lifecycle.send({ text: "no" }, effectContext(h.identity))).ok).toBe(false);
});

test.each([
  "never",
  {
    granular: {
      sandbox_approval: false,
      rules: false,
      skill_approval: false,
      request_permissions: false,
      mcp_elicitations: false,
    },
  },
])("approval bypass is exposed as a coverage gap", async (approvalPolicy) => {
  const h = await recoveryFixture();
  const policy = CodexPolicy.from(
    h.identity,
    { validated: true, laneId: h.identity.laneId, connEpoch: h.identity.connEpoch, agentRealPath: "/approved/codex" },
    { cwd: "/lane", approvalPolicy },
  );
  expect(policy.ok).toBe(true);
  if (!policy.ok) return;
  expect(policy.value.capabilities(driverFixture().driver.capabilities()).approvalCoverage.exec).toBe("not_gated");
});

test.each(["0.173.0", "9.0.0"])("driver discovers %s through the pinned real executable path", async (version) => {
  const h = driverFixture(version);
  const readiness = await h.driver.discover(h.request.instance);
  expect(readiness.versionStatus).toBe(version === "0.173.0" ? "tested" : "untested");
  expect(h.commands).toMatchObject([{ executable: "/approved/codex", argv: ["--version"] }]);
  expect(h.writes).toEqual([]);
});
test("untested driver cannot launch without exact owner version opt-in", async () => {
  const h = driverFixture("9.0.0");
  expect((await h.driver.start(h.request)).ok).toBe(false);
  expect(h.launches()).toBe(0);
  const result = await h.driver.start({
    ...h.request,
    instance: { ...h.request.instance, versionOptIn: { version: "9.0.0", recordedAt: h.request.ports.clock.now() } },
  });
  expect(result.ok).toBe(true);
  if (result.ok) await result.value.close();
});
test.each(["0.173.0", "9.0.0", "malformed"])(
  "initialize version %s must agree before thread creation",
  async (version) => {
    const h = driverFixture("0.173.0", version);
    const result = await h.driver.start(h.request);
    expect(result.ok).toBe(version === "0.173.0");
    expect(h.writes.some((frame) => frame["method"] === "thread/start")).toBe(version === "0.173.0");
    if (result.ok) await result.value.close();
    else expect(h.stops()).toBeGreaterThan(0);
  },
);
