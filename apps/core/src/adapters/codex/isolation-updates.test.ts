import { expect, test } from "bun:test";

import { testIdentity, VirtualScheduler } from "../../../../../packages/testkit/src/agents/ports.ts";
import { IsolationGate } from "./isolation-gate.ts";
import { CodexPolicy } from "./policy.ts";
import { reportedSettings as threadSettings, fullyReported, reportedThread } from "./settings-fixture.test.ts";

function fixture(skills: unknown = { data: [{ cwd: "/lane", skills: [], errors: [] }] }) {
  const identity = testIdentity();
  const policy = CodexPolicy.from(
    identity,
    { validated: true, laneId: identity.laneId, connEpoch: identity.connEpoch, agentRealPath: "/codex" },
    { cwd: "/lane", approvalPolicy: "on-request" },
  );
  if (!policy.ok) throw new Error("fixture_policy");
  const calls: { method: string; params: unknown }[] = [],
    stops: string[] = [];
  const gate = new IsolationGate(
    {
      scheduler: new VirtualScheduler(),
      decline: async () => ({ ok: true, value: true }),
      stop: (reason) => {
        stops.push(reason);
      },
      rpc: {
        request: async (method, params) => {
          calls.push({ method, params });
          return {
            ok: true,
            value:
              method === "account/read"
                ? { account: { type: "apiKey" } }
                : method === "hooks/list"
                  ? { data: [{ cwd: "/lane", hooks: [], errors: [], warnings: [] }] }
                  : method === "skills/list"
                    ? skills
                    : { data: [], nextCursor: null },
          };
        },
      },
    },
    "/lane",
    policy.value,
  );
  return { gate, calls, stops };
}
test("pinned thread accepts its local settings snapshot after the turn receipt", async () => {
  const h = fixture();
  await h.gate.beforeThread();
  const environments = [{ environmentId: "local", cwd: "/lane", runtimeWorkspaceRoots: ["/lane"] }];
  await h.gate.afterThread("thread", { ...reportedThread, thread: { ...reportedThread.thread, environments } });
  h.gate.expectTurn("thread");
  const settings = {
    ...threadSettings,
    environments,
    sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" },
  };
  expect(
    await h.gate.observe({
      kind: "notification",
      method: "thread/settings/updated",
      params: { threadId: "thread", threadSettings: settings },
    }),
  ).toBe(false);
  expect(h.stops).toEqual([]);
  expect(h.gate.ready).toBe(true);
});

test("requested externalSandbox settings are expected, unsolicited changes are not", async () => {
  const h = fixture();
  await h.gate.beforeThread();
  await h.gate.afterThread("thread", reportedThread);
  expect(
    await h.gate.observe({
      kind: "notification",
      method: "thread/settings/updated",
      params: { threadId: "thread", threadSettings },
    }),
  ).toBe(false);
  h.gate.expectTurn("thread");
  const settings = { ...threadSettings, sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" } };
  expect(
    await h.gate.observe({
      kind: "notification",
      method: "thread/settings/updated",
      params: { threadId: "thread", threadSettings: settings },
    }),
  ).toBe(false);
  expect(h.gate.ready).toBe(true);
  expect(
    await h.gate.observe({
      kind: "notification",
      method: "thread/settings/updated",
      params: { threadId: "thread", threadSettings: { ...settings, model: "unexpected" } },
    }),
  ).toBe(true);
});
test.each([
  { data: [{ cwd: "/lane", skills: [], errors: [] }] },
  {
    data: [
      { cwd: "/other", skills: [{}], errors: [] },
      { cwd: "/lane", skills: [], errors: [] },
    ],
  },
])("skills invalidation with an empty scoped rescan preserves isolation", async (skills) => {
  const h = fixture(skills);
  await h.gate.beforeThread();
  await h.gate.afterThread("thread", fullyReported);
  const checking = h.gate.observe({ kind: "notification", method: "skills/changed", params: {} });
  expect(h.gate.ready).toBe(false);
  expect(await checking).toBe(false);
  expect(h.gate.ready).toBe(true);
  expect(h.calls.at(-1)).toEqual({ method: "skills/list", params: { cwds: ["/lane"], forceReload: true } });
  expect(h.stops).toEqual([]);
});
test.each([
  { data: [] },
  { data: [{ cwd: "/lane", skills: [{}], errors: [] }] },
  { data: [{ cwd: "/lane", skills: [], errors: [{}] }] },
])("skills rescan fails closed on active or missing evidence", async (skills) => {
  const h = fixture(skills);
  expect(await h.gate.observe({ kind: "notification", method: "skills/changed", params: {} })).toBe(true);
  expect(h.stops).toEqual(["isolation_broken"]);
});

test.each([
  { data: [] },
  { data: [{ cwd: "/lane", skills: [{}], errors: [] }] },
  { data: [{ cwd: "/lane", skills: [], errors: [{}] }] },
  {
    data: [
      { cwd: "/lane", skills: [], errors: [] },
      { cwd: "/lane", skills: [], errors: [] },
    ],
  },
])("startup rejects the same active, ambiguous or missing skill evidence as invalidation", async (skills) => {
  const h = fixture(skills);
  expect((await h.gate.beforeThread()).ok).toBe(false);
  expect(h.gate.ready).toBe(false);
  expect(h.stops).toEqual(["isolation_check_failed"]);
});

test("skills introduced during thread creation fail the post-thread check", async () => {
  const skills = { data: [{ cwd: "/lane", skills: [] as unknown[], errors: [] }] };
  const h = fixture(skills);
  expect((await h.gate.beforeThread()).ok).toBe(true);
  skills.data[0]!.skills.push({ name: "unrequested" });
  expect((await h.gate.afterThread("thread")).ok).toBe(false);
  expect(h.gate.ready).toBe(false);
  expect(h.calls.filter((call) => call.method === "skills/list")).toHaveLength(2);
});
