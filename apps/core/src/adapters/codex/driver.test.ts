import { expect, test } from "bun:test";

import { effectContext, testIdentity } from "../../../../../packages/testkit/src/agents/ports.ts";
import { driverFixture } from "./driver-fixture.test.ts";
import { prepareLaunch } from "./launch.ts";
import { CodexLifecycle } from "./lifecycle.ts";
import { CodexPolicy } from "./policy.ts";
import { recoveryFixture } from "./recovery-fixture.test.ts";
import { createCodexRuntime } from "./session-runtime.ts";
import { CodexSession } from "./session.ts";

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

test.each(["0.177.3", "9.0.0"])("driver discovers %s through the pinned real executable path", async (version) => {
  const h = driverFixture(version);
  const readiness = await h.driver.discover(h.request.instance);
  expect(readiness.versionStatus).toBe(version === "0.177.3" ? "tested" : "untested");
  expect(h.commands).toMatchObject([{ executable: "/approved/codex", argv: ["--version"] }]);
  expect(h.writes).toEqual([]);
});
test("untested driver cannot launch without exact owner version opt-in", async () => {
  const h = driverFixture("9.0.0");
  expect((await h.driver.start(h.request)).ok).toBe(false);
  expect(h.launches()).toBe(0);
  expect(h.commands.every((c) => c.argv[0] === "--version")).toBe(true);
  const result = await h.driver.start({
    ...h.request,
    instance: { ...h.request.instance, versionOptIn: { version: "9.0.0", recordedAt: h.request.ports.clock.now() } },
  });
  expect(result.ok).toBe(true);
  if (result.ok) await result.value.close();
});
test.each(["0.177.3", "9.0.0", "malformed"])(
  "initialize version %s must agree before thread creation",
  async (version) => {
    const h = driverFixture("0.177.3", version);
    const result = await h.driver.start(h.request);
    expect(result.ok).toBe(version === "0.177.3");
    expect(h.writes.some((frame) => frame["method"] === "thread/start")).toBe(version === "0.177.3");
    if (result.ok) await result.value.close();
    else expect(h.stops()).toBeGreaterThan(0);
  },
);

test("runtime refuses caller-authored ready status before any session work", async () => {
  const h = driverFixture();
  const policy = CodexPolicy.from(h.request.identity, h.binding.context.profile, h.binding.mandate);
  if (!policy.ok) throw new Error("fixture_policy");
  const readiness = JSON.parse(
    JSON.stringify({
      instanceId: h.request.instance.instanceId,
      status: "ready",
      versionStatus: "tested",
      detectedVersion: "0.177.3",
      coverageGaps: [],
    }),
  );
  const runtime = await createCodexRuntime({
    ...h.binding,
    request: h.request,
    policy: policy.value,
    readiness,
    capabilities: h.driver.capabilities(),
  });
  expect(runtime.ok).toBe(false);
  expect(h.commands).toEqual([]);
  expect(h.writes).toEqual([]);
});

test("lifecycle refuses a caller-authored ready object before thread/start", async () => {
  const h = await recoveryFixture();
  const driver = driverFixture();
  const policy = CodexPolicy.from(
    h.identity,
    { validated: true, laneId: h.identity.laneId, connEpoch: h.identity.connEpoch, agentRealPath: "/approved/codex" },
    { cwd: "/lane", approvalPolicy: "on-request" },
  );
  if (!policy.ok) throw new Error("fixture_policy");
  const lifecycle = new CodexLifecycle({
    identity: h.identity,
    rpc: h.rpc,
    isolation: h.isolation,
    policy: policy.value,
    readiness: JSON.parse('{"status":"ready","versionStatus":"tested"}'),
    capabilities: driver.driver.capabilities(),
    clock: driver.request.ports.clock,
    redact: (text) => text,
    onEvent: () => {},
  });
  const starting = lifecycle.start(effectContext(h.identity));
  const outcome = await Promise.race([starting.then(() => "refused"), h.waitWrites(3).then(() => "thread-written")]);
  h.transport.close();
  expect(outcome).toBe("refused");
  expect((await starting).ok).toBe(false);
});

test("inventory requires the driver's original context-bound proof and follows --version", async () => {
  const h = driverFixture();
  const checked = await h.driver.verify(h.request.instance);
  if (!checked.ok) throw new Error("fixture_readiness");
  const forged = JSON.parse(JSON.stringify(checked.value));
  expect((await prepareLaunch(h.binding.context, h.binding.inspect, forged)).ok).toBe(false);
  expect(h.commands.map((c) => c.argv)).toEqual([["--version"]]);
  expect((await prepareLaunch(h.binding.context, h.binding.inspect, checked.value)).ok).toBe(true);
  expect(h.commands.map((c) => c.argv)).toEqual([["--version"], ["mcp", "list", "--json"]]);
  expect((await prepareLaunch({ ...h.binding.context, cwd: "/changed" }, h.binding.inspect, checked.value)).ok).toBe(
    false,
  );
});

test("arrival-bounded unknown reply preserves earlier turn completion through production runtime", async () => {
  const h = driverFixture();
  const started = await h.driver.start(h.request);
  if (!started.ok || !(started.value instanceof CodexSession)) throw new Error("fixture_session");
  const session = started.value;
  expect((await session.send({ text: "work" }, effectContext(h.request.identity))).ok).toBe(true);
  await session.checkpoint();
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const commit = h.binding.store.commit.bind(h.binding.store);
  h.binding.store.commit = async (...args) => {
    entered.resolve();
    await release.promise;
    return commit(...args);
  };
  h.emit({ method: "turn/completed", params: { threadId: "thread", turn: { id: "turn", status: "completed" } } });
  await entered.promise;
  h.emit({ id: 91, method: "unsupported", params: {} });
  try {
    h.scheduler.advance(1000);
    expect(h.writes.at(-1)).toEqual({ id: 91, error: { code: -32601, message: "Method not supported" } });
    expect(h.events.filter((e) => e.type === "session.error")).toEqual([]);
    expect(h.stops()).toBe(1);
  } finally {
    release.resolve();
    expect((await session.send({ text: "forbidden" }, effectContext(h.request.identity))).ok).toBe(false);
    await session.close();
  }
  const completedAt = h.events.findIndex((e) => e.type === "turn.completed");
  const errorAt = h.events.findIndex((e) => e.type === "session.error");
  expect(completedAt).toBeGreaterThanOrEqual(0);
  expect(errorAt).toBeGreaterThan(completedAt);
  expect(h.events.filter((e) => e.type === "turn.completed")).toHaveLength(1);
});
