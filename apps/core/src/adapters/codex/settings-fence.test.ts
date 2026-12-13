import { expect, test } from "bun:test";

import { effectContext, testIdentity } from "../../../../../packages/testkit/src/agents/ports.ts";
import { CodexPolicy } from "./policy.ts";
import { SettingsFence } from "./settings-fence.ts";
import { reportedThread, reportedSettings, fullyReported, settingsLifecycle } from "./settings-fixture.test.ts";

function fence() {
  const identity = testIdentity();
  const policy = CodexPolicy.from(
    identity,
    { validated: true, laneId: identity.laneId, connEpoch: identity.connEpoch, agentRealPath: "/codex" },
    { cwd: "/lane", approvalPolicy: "on-request" },
  );
  if (!policy.ok) throw new Error("fixture_policy");
  return new SettingsFence(policy.value);
}

test("pre-turn sandbox expectation follows the actual thread response", () => {
  const h = fence();
  const settings = {
    ...reportedSettings,
    cwd: "/lane",
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    environments: null,
    sandboxPolicy: { type: "readOnly", networkAccess: true },
  };
  h.bind("thread", { ...fullyReported, sandbox: settings.sandboxPolicy });
  expect(h.matches({ threadId: "thread", threadSettings: settings })).toBe(true);
});

test.each([
  { effort: "high" },
  { summary: "unknown" },
  { personality: "unknown" },
  {
    collaborationMode: {
      ...reportedSettings.collaborationMode,
      settings: { ...reportedSettings.collaborationMode.settings, developer_instructions: "unrequested" },
    },
  },
])("first notification cannot establish an unrequested setting baseline", (change) => {
  for (const response of [reportedThread, fullyReported]) {
    const h = fence();
    h.bind("thread", response);
    expect(h.matches({ threadId: "thread", threadSettings: { ...reportedSettings, ...change } })).toBe(false);
  }
});

test("pinned start accepts the derived default collaboration without learning presentation settings", () => {
  const h = fence();
  h.bind("thread", reportedThread);
  const saved = h.checkpoint();
  expect(h.matches({ threadId: "thread", threadSettings: reportedSettings })).toBe(true);
  const settings = { ...reportedSettings, summary: "auto", personality: "none" };
  expect(h.matches({ threadId: "thread", threadSettings: settings })).toBe(true);
  expect(h.checkpoint()).toEqual(saved);
  h.bind("thread", fullyReported);
  expect(h.matches({ threadId: "thread", threadSettings: settings })).toBe(false);
});

test.each([
  { activePermissionProfile: { id: "unrequested", extends: null } },
  { modelProvider: "unrequested" },
  { disabledPluginIds: ["unrequested"] },
  {
    collaborationMode: {
      ...reportedSettings.collaborationMode,
      settings: { ...reportedSettings.collaborationMode.settings, developer_instructions: "unrequested" },
    },
  },
])("live restore retains settings baseline before and after isolation recheck", async (change) => {
  const first = await settingsLifecycle();
  expect((await first.lifecycle.start(effectContext(first.identity))).ok).toBe(true);
  const saved = first.lifecycle.checkpoint();
  for (const recheck of [false, true]) {
    const next = await settingsLifecycle(fullyReported, first.identity);
    expect(next.lifecycle.restore(saved).ok).toBe(true);
    if (recheck) expect((await next.lifecycle.recheckIsolation()).ok).toBe(true);
    await next.lifecycle.fenceIsolation(
      {
        kind: "notification",
        method: "thread/settings/updated",
        params: { threadId: "thread", threadSettings: { ...reportedSettings, ...change } },
      },
      next.source,
    );
    expect(next.lifecycle.snapshot().state).toBe("closed");
  }
});

test("unchanged fully attested settings survive live restore without learning from notices", async () => {
  const first = await settingsLifecycle();
  expect((await first.lifecycle.start(effectContext(first.identity))).ok).toBe(true);
  const saved = first.lifecycle.checkpoint();
  const next = await settingsLifecycle(fullyReported, first.identity);
  expect(next.lifecycle.restore(saved).ok).toBe(true);
  expect((await next.lifecycle.recheckIsolation()).ok).toBe(true);
  await next.lifecycle.fenceIsolation(
    {
      kind: "notification",
      method: "thread/settings/updated",
      params: { threadId: "thread", threadSettings: reportedSettings },
    },
    next.source,
  );
  expect(next.lifecycle.workReady).toBe(true);
  expect(next.lifecycle.checkpoint().settings).toEqual(saved.settings);
  const missing = await settingsLifecycle(fullyReported, first.identity);
  expect(missing.lifecycle.restore({ ...saved, settings: undefined }).ok).toBe(false);
});

test("settings checkpoint retains explicit unknowns and no instruction plaintext", () => {
  const h = fence();
  h.bind("thread", reportedThread);
  const saved = h.checkpoint();
  expect(saved?.hashes["summary"]).toBeNull();
  expect(saved?.hashes["personality"]).toBeNull();
  expect(saved?.hashes["collaborationMode"]).toBeNull();
  h.bind("thread", {
    ...fullyReported,
    collaborationMode: {
      ...reportedSettings.collaborationMode,
      settings: { ...reportedSettings.collaborationMode.settings, developer_instructions: "synthetic-secret" },
    },
  });
  expect(JSON.stringify(h.checkpoint())).not.toContain("synthetic-secret");
});
