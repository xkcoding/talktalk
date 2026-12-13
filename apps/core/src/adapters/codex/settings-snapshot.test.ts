import { expect, test } from "bun:test";

import { reportedSettings, reportedThread, settingsLifecycle } from "./settings-fixture.test.ts";

const local = { environmentId: "local", cwd: "/lane", runtimeWorkspaceRoots: ["/lane"] };
const sandboxPolicy = { type: "externalSandbox", networkAccess: "restricted" };
const settings = { ...reportedSettings, sandboxPolicy, environments: [local] };
const mode = settings.collaborationMode;

test.each([
  { approvalPolicy: "never" },
  { approvalsReviewer: "guardian_subagent" },
  { sandboxPolicy: { ...sandboxPolicy, networkAccess: "enabled" } },
  { sandboxPolicy: { ...sandboxPolicy, writableRoots: ["/outside"] } },
  { sandboxPolicy: { type: "dangerFullAccess" } },
  { activePermissionProfile: { id: ":workspace", extends: null } },
  { cwd: "/outside" },
  { modelProvider: "other" },
  { model: "other" },
  { environments: [{ ...local, environmentId: "remote" }] },
  { environments: [{ ...local, cwd: "/outside" }] },
  { environments: [{ ...local, runtimeWorkspaceRoots: ["/outside"] }] },
  { disabledPluginIds: ["changed"] },
  { multiAgentMode: "automatic" },
  { serviceTier: "priority" },
  { effort: "high" },
  { collaborationMode: { ...mode, mode: "plan" } },
  { collaborationMode: { ...mode, settings: { ...mode.settings, developer_instructions: "injected" } } },
  { collaborationMode: { ...mode, settings: { ...mode.settings, model: "other" } } },
  { collaborationMode: { ...mode, settings: { ...mode.settings, extra: true } } },
  { unknown: true },
  { sandboxPolicy: undefined, unknown: true },
])("rejects drift in a post-write snapshot %j", async (change) => {
  const { gate } = await settingsLifecycle();
  await gate.beforeThread();
  await gate.afterThread("thread", { ...reportedThread, thread: { ...reportedThread.thread, environments: [local] } });
  gate.expectTurn("thread");
  const observe = (threadSettings: unknown) =>
    gate.observe({
      kind: "notification",
      method: "thread/settings/updated",
      params: { threadId: "thread", threadSettings },
    });
  expect(await observe(settings)).toBe(false);
  expect(await observe({ ...settings, ...change })).toBe(true);
  expect(gate.ready).toBe(false);
});

test.each([{ threadId: "other" }, { extra: true }])(
  "rejects wrong identity or unknown notification fields %j",
  async (change) => {
    const { gate } = await settingsLifecycle();
    await gate.beforeThread();
    await gate.afterThread("thread", reportedThread);
    expect(
      await gate.observe({
        kind: "notification",
        method: "thread/settings/updated",
        params: { threadId: "thread", threadSettings: reportedSettings, ...change },
      }),
    ).toBe(true);
  },
);

test.each([
  { ...local, environmentId: "remote" },
  { ...local, cwd: "/outside" },
  { ...local, runtimeWorkspaceRoots: ["/outside"] },
  { ...local, unknown: true },
])("even an echoed environment must be confined to this lane %j", async (env) => {
  const { gate } = await settingsLifecycle();
  await gate.beforeThread();
  await gate.afterThread("thread", { ...reportedThread, thread: { ...reportedThread.thread, environments: [env] } });
  expect(
    await gate.observe({
      kind: "notification",
      method: "thread/settings/updated",
      params: { threadId: "thread", threadSettings: { ...reportedSettings, environments: [env] } },
    }),
  ).toBe(true);
});
