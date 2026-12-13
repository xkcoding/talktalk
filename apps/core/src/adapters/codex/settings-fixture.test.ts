import { testIdentity, VirtualScheduler, virtualClock } from "../../../../../packages/testkit/src/agents/ports.ts";
import { codexCapabilities } from "./driver.ts";
import type { ThreadSettings } from "./generated/v2/ThreadSettings.ts";
import type { ThreadStartResponse } from "./generated/v2/ThreadStartResponse.ts";
import { IsolationGate } from "./isolation-gate.ts";
import { CodexLifecycle } from "./lifecycle.ts";
import { CodexPolicy } from "./policy.ts";
import { readinessFixture } from "./readiness-fixture.test.ts";

// Every setting-bearing field of the pinned start response; unrelated thread metadata is synthetic.
export const reportedThread: ThreadStartResponse = {
  thread: {
    id: "thread",
    cwd: "/lane",
    environments: null,
    extra: null,
    sessionId: "session",
    forkedFromId: null,
    attachedToThreadId: null,
    parentThreadId: null,
    preview: "",
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: "legacy",
    modelProvider: "openai",
    model: "model",
    reasoningEffort: "medium",
    createdAt: 0,
    updatedAt: 0,
    recencyAt: null,
    status: { type: "idle" },
    path: null,
    cliVersion: "0.177.3",
    originator: null,
    source: "appServer",
    canAcceptDirectInput: true,
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: null,
    daybreakEnabled: null,
    daybreakProgramPropagationEnrolled: null,
    turns: [],
  },
  cwd: "/lane",
  model: "model",
  modelProvider: "openai",
  serviceTier: null,
  disabledPluginIds: [],
  runtimeWorkspaceRoots: [],
  instructionSources: [],
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
  sandbox: { type: "readOnly", networkAccess: false },
  activePermissionProfile: null,
  reasoningEffort: "medium",
  multiAgentMode: "explicitRequestOnly",
};
export const reportedSettings: ThreadSettings = {
  cwd: "/lane",
  model: "model",
  modelProvider: "openai",
  serviceTier: null,
  disabledPluginIds: [],
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
  sandboxPolicy: reportedThread.sandbox,
  activePermissionProfile: null,
  effort: "medium",
  multiAgentMode: "explicitRequestOnly",
  environments: null,
  summary: null,
  personality: null,
  collaborationMode: {
    mode: "default",
    settings: { model: "model", reasoning_effort: "medium", developer_instructions: null },
  },
};
// A response with explicit extra attestations exercises equality independently of the pin's unknowns.
export const fullyReported = {
  ...reportedThread,
  summary: null,
  personality: null,
  collaborationMode: reportedSettings.collaborationMode,
};
function settingsPolicy(identity = testIdentity()) {
  const policy = CodexPolicy.from(
    identity,
    { validated: true, laneId: identity.laneId, connEpoch: identity.connEpoch, agentRealPath: "/codex" },
    { cwd: "/lane", approvalPolicy: "on-request" },
  );
  if (!policy.ok) throw new Error("fixture_policy");
  return { identity, policy: policy.value };
}
export async function settingsLifecycle(response: Record<string, unknown> = fullyReported, identity = testIdentity()) {
  const { policy } = settingsPolicy(identity);
  const scheduler = new VirtualScheduler();
  const gate = new IsolationGate(
    {
      scheduler,
      decline: async () => ({ ok: true, value: true }),
      stop: () => {},
      rpc: {
        request: async (method) => ({
          ok: true,
          value:
            method === "account/read"
              ? { account: { type: "apiKey" } }
              : method === "hooks/list"
                ? { data: [{ cwd: "/lane", hooks: [], errors: [], warnings: [] }] }
                : method === "skills/list"
                  ? { data: [{ cwd: "/lane", skills: [], errors: [] }] }
                  : { data: [], nextCursor: null },
        }),
      },
    },
    "/lane",
    policy,
  );
  const source = { kind: "journal" as const, laneId: identity.laneId, connEpoch: identity.connEpoch, journalOffset: 1 };
  const lifecycle = new CodexLifecycle({
    identity,
    policy,
    isolation: gate,
    clock: virtualClock(scheduler),
    readiness: await readinessFixture(identity),
    capabilities: codexCapabilities(),
    redact: (s) => s,
    onEvent: () => {},
    rpc: {
      submit: (_method, _params, ctx) => ({
        written: Promise.resolve({ ok: true, value: { delivery: "accepted_locally", outboxId: ctx.outboxId } }),
        response: Promise.resolve({ ok: true, value: { value: response, source } }),
      }),
    },
  });
  return { lifecycle, gate, identity, source };
}
