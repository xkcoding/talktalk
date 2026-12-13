import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { drive } from "../../kernel/fakes.ts";
import { ContractClient } from "./contract-client.ts";
import { CodexPolicy } from "./policy.ts";
import { readinessFixture } from "./readiness-fixture.test.ts";
import { realBridgeFixture } from "./real-host-fixture.test.ts";
import { reportedSettings, reportedThread } from "./settings-fixture.test.ts";

// Real C7 records and durable write receipts with a synthetic child and process table.
type Bridge = Awaited<ReturnType<typeof realBridgeFixture>>;
const threadId = "contract-thread";
const method = "thread/settings/updated";
const emittedAtMs = 1796893203475;
const settings = (cwd: string) => ({
  ...reportedSettings,
  cwd,
  approvalPolicy: "untrusted",
  environments: [{ environmentId: "local", cwd, runtimeWorkspaceRoots: [cwd] }],
  sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" },
});
function fakeStdio(h: Bridge) {
  const pending: string[] = [];
  let ready = Promise.withResolvers<void>();
  const write = h.connection.write.write.bind(h.connection.write);
  // Synchronize fake stdout with the real write result, including the durable receipt.
  h.connection.write.write = async (line, ctx) => {
    const result = await write(line, ctx);
    if (result.written) {
      pending.push(h.writes.at(-1)!);
      ready.resolve();
    }
    return result;
  };
  const cwd = h.layout.plan.cwd;
  const next = async (expected: string | undefined) => {
    await ready.promise;
    // Drain the receipt continuations before the child sends a notification.
    await drive(h.ports.time, ready.promise);
    const frame = JSON.parse(pending.shift()!);
    if (!pending.length) ready = Promise.withResolvers<void>();
    expect(frame.method).toBe(expected);
    return frame;
  };
  const reply = async (expected: string, result: unknown) => {
    const frame = await next(expected);
    h.emit({ id: frame.id, result });
  };
  const skills = () => reply("skills/list", { data: [{ cwd, skills: [], errors: [] }] });
  const discovery = async () => {
    await reply("hooks/list", { data: [{ cwd, hooks: [], errors: [], warnings: [] }] });
    await skills();
    await reply("mcpServerStatus/list", {
      data: Array.from({ length: 8 }, () => ({ tools: {}, serverInfo: null, runtimeStatus: "disabled" })),
      nextCursor: null,
    });
  };
  return {
    next,
    skills,
    async open(resume: boolean) {
      await reply("initialize", { userAgent: "talktalk/0.177.3" });
      await next("initialized");
      await reply("config/read", { config: { model_provider: "openai" } });
      await reply("account/read", { account: { type: "chatgpt" } });
      await discovery();
      const snapshot = settings(cwd);
      await reply(resume ? "thread/resume" : "thread/start", {
        ...reportedThread,
        cwd,
        approvalPolicy: snapshot.approvalPolicy,
        thread: { ...reportedThread.thread, id: threadId, cwd, environments: snapshot.environments },
        ...(resume ? { collaborationMode: snapshot.collaborationMode } : {}),
      });
      await discovery();
    },
  };
}
async function commandFrames(h: Bridge, wire: ReturnType<typeof fakeStdio>, resume: boolean) {
  const { plan } = h.layout;
  const command = resume ? plan.resumeCommand : plan.executeCommand;
  const marker = resume ? plan.resumeMarker : plan.executeMarker;
  const ids = { threadId, turnId: "turn" };
  const notify = (name: string, params: object) => h.emit({ method: name, emittedAtMs, params });
  notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: [] } });
  notify("account/rateLimits/updated", { rateLimits: { primary: null, secondary: null } });
  notify("turn/plan/updated", { ...ids, plan: [{ step: "probe", status: "inProgress" }] });
  const item = {
    id: "command",
    type: "commandExecution",
    command,
    cwd: plan.cwd,
    status: "inProgress",
    commandActions: [],
  };
  notify("item/started", { ...ids, item, startedAtMs: emittedAtMs });
  h.emit({
    method: "item/commandExecution/requestApproval",
    id: 42,
    params: {
      ...ids,
      itemId: item.id,
      kind: "command",
      command,
      cwd: plan.cwd,
      startedAtMs: emittedAtMs,
      environmentId: "local",
      approvalId: null,
      commandActions: [],
      availableDecisions: ["accept", "decline", "cancel"],
    },
  });
  expect(await wire.next(undefined)).toEqual({ id: 42, result: { decision: "accept" } });
  notify("serverRequest/resolved", { threadId, requestId: 42 });
  notify("item/commandExecution/outputDelta", { ...ids, itemId: item.id, delta: marker });
  notify("item/completed", {
    ...ids,
    item: { ...item, status: "completed", exitCode: 0, aggregatedOutput: marker },
    completedAtMs: emittedAtMs,
  });
  const last = {
    inputTokens: 12,
    cachedInputTokens: 2,
    cacheWriteInputTokens: 0,
    outputTokens: 4,
    reasoningOutputTokens: 0,
    totalTokens: 16,
  };
  notify("thread/tokenUsage/updated", { ...ids, tokenUsage: { last, total: last, modelContextWindow: null } });
  notify("item/started", { ...ids, item: { type: "agentMessage", id: "message", text: "" }, startedAtMs: emittedAtMs });
  notify("item/agentMessage/delta", { ...ids, itemId: "message", delta: "ok" });
  notify("item/completed", {
    ...ids,
    item: { type: "agentMessage", id: "message", text: "ok" },
    completedAtMs: emittedAtMs,
  });
}

test.each([
  { resume: false, widen: false, timestamp: false },
  { resume: true, widen: false, timestamp: false },
  { resume: false, widen: false, timestamp: true },
  { resume: true, widen: false, timestamp: true },
  { resume: false, widen: true, timestamp: true },
  { resume: true, widen: true, timestamp: true },
])("run 5 through contract client and C7 before turn/start response %j", async ({ resume, widen, timestamp }) => {
  const h = await realBridgeFixture();
  const { identity, laneControl } = h.connection;
  const { plan, profileSha256 } = h.layout;
  const { cwd } = plan;
  const policy = CodexPolicy.from(
    identity,
    {
      validated: true,
      laneId: identity.laneId,
      connEpoch: identity.connEpoch,
      agentRealPath: laneControl.agentRealPath,
    },
    { cwd, approvalPolicy: "untrusted" },
  );
  if (!policy.ok) throw new Error("fixture_policy");
  const client = new ContractClient(
    h.connection,
    plan,
    profileSha256,
    policy.value,
    "fixture",
    await readinessFixture(identity, cwd, "untrusted", "0.177.3", false),
  );
  const wire = fakeStdio(h);
  const journal = () => readFileSync(path.join(h.layout.profile.controlDir, "journal.ndjson"), "utf8");
  try {
    const [started] = await Promise.all([client.start(resume ? threadId : undefined), wire.open(resume)]);
    expect(started).toBe(threadId);
    const phase = client.turn(resume ? "resume" : "execute", "synthetic probe");
    void phase.catch(() => {});
    await wire.skills();
    const turn = await wire.next("turn/start");
    expect(turn.id).toBe("lifecycle:8");
    expect(turn.params.sandboxPolicy).toEqual(settings(cwd).sandboxPolicy);
    const threadSettings = settings(cwd);
    if (widen) threadSettings.sandboxPolicy.networkAccess = "enabled";
    h.emit({ method, ...(timestamp ? { emittedAtMs } : {}), params: { threadId, threadSettings } });
    const active = { id: "turn", status: "inProgress", items: [] };
    if (!widen) {
      h.emit({ id: turn.id, result: { turn: active } });
      h.emit({ method: "turn/started", emittedAtMs, params: { threadId, turn: active } });
      await Promise.race([commandFrames(h, wire, resume), phase]);
      h.emit({ method: "turn/completed", emittedAtMs, params: { threadId, turn: { ...active, status: "completed" } } });
    }
    const terminal = await phase.then(
      (report) => report.terminal,
      (error: Error) => error.message,
    );
    if (widen) await drive(h.ports.time, h.exited);
    const record = journal()
      .split("\n")
      .find((line) => line.includes("contractSettings"));
    const projected = JSON.parse(JSON.parse(record!).line);
    expect(projected.params.contractSettings).toMatchObject({
      shape: true,
      threadId: true,
      modelProvider: true,
      sandboxPolicy: !widen,
    });
    expect(JSON.stringify(projected)).not.toContain(String(emittedAtMs));
    if (widen) {
      expect(terminal).toBe("contract_connection_failed");
      expect(journal()).toContain("contract_close");
      return;
    }
    expect(Object.values(projected.params.contractSettings).every(Boolean)).toBe(true);
    expect(terminal).toBe("completed");
    const evidence = await phase;
    expect(evidence.approvals[0]?.resolution).toBe("answered");
    expect(evidence.executions[0]?.marker).toBe(true);
    expect(journal()).not.toContain("contract_close");
  } finally {
    await drive(h.ports.time, client.close());
    await h.close();
  }
});
