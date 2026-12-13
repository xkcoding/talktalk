import { expect, test } from "bun:test";

import { ContractClient } from "./contract-client.ts";
import { connectionFixture, contractHash, contractPlan, probeFields, probeItem } from "./contract-fixture.test.ts";
import { CodexPolicy } from "./policy.ts";
import { readinessFixture } from "./readiness-fixture.test.ts";

test("contained client emits explicit policies and waits for actual command completion", async () => {
  const h = connectionFixture();
  const policy = CodexPolicy.from(
    h.connection.identity,
    {
      validated: true,
      laneId: h.connection.identity.laneId,
      connEpoch: h.connection.identity.connEpoch,
      agentRealPath: "/approved/codex",
    },
    { cwd: contractPlan.cwd, approvalPolicy: "untrusted" },
  );
  if (!policy.ok) throw new Error("fixture_policy_failed");
  const deadlines: number[] = [];
  const client = new ContractClient(
    {
      ...h.connection,
      scheduler: {
        after(ms, callback) {
          deadlines.push(ms);
          return h.scheduler.after(ms, callback);
        },
      },
    },
    { ...contractPlan, phaseTimeoutMs: { execute: 180_000 } },
    contractHash,
    policy.value,
    contractHash,
    await readinessFixture(h.connection.identity, contractPlan.cwd, "untrusted", "0.177.3", false),
  );
  await client.start();
  expect(h.storeCommits()).toBeGreaterThan(0);
  const turning = client.turn("execute", "approved test prompt");
  await h.accepted();
  h.emit({
    method: "item/started",
    params: {
      threadId: "thread",
      turnId: "turn",
      item: probeItem(contractPlan.executeCommand),
    },
  });
  h.emit({
    id: "approval",
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread",
      turnId: "turn",
      itemId: "item",
      kind: "command",
      ...probeFields(contractPlan.executeCommand),
    },
  });
  await h.waitAnswer("approval");
  expect(deadlines).toContain(180_000);
  expect(deadlines).not.toContain(120_000);
  h.emit({ method: "serverRequest/resolved", params: { threadId: "thread", requestId: "approval" } });
  h.emit({
    method: "item/completed",
    params: {
      threadId: "thread",
      turnId: "turn",
      item: {
        ...probeItem(contractPlan.executeCommand),
        exitCode: 0,
        status: "completed",
        aggregatedOutput: contractPlan.executeMarker,
      },
    },
  });
  h.emit({ method: "turn/completed", params: { threadId: "thread", turn: { id: "turn", status: "completed" } } });
  const report = await turning;
  expect(report.executions[0]?.marker).toBe(true);
  expect(report.approvals[0]?.resolution).toBe("answered");
  expect(h.writes.find((frame) => frame["method"] === "thread/start")).toMatchObject({
    params: { sandbox: "read-only", approvalsReviewer: "user" },
  });
  expect(h.writes.find((frame) => frame["method"] === "turn/start")).toMatchObject({
    params: { sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" } },
  });
  await client.close();
  expect(h.stops()).toBe(1);
});

test.each(["unexpected-command", "invalid-decisions", "hook", "file-move"])(
  "contained harness refuses %s without accepting it",
  async (variant) => {
    const h = connectionFixture();
    const policy = CodexPolicy.from(
      h.connection.identity,
      {
        validated: true,
        laneId: h.connection.identity.laneId,
        connEpoch: h.connection.identity.connEpoch,
        agentRealPath: "/approved/codex",
      },
      { cwd: contractPlan.cwd, approvalPolicy: "untrusted" },
    );
    if (!policy.ok) throw new Error("fixture_policy_failed");
    const client = new ContractClient(
      h.connection,
      contractPlan,
      contractHash,
      policy.value,
      contractHash,
      await readinessFixture(h.connection.identity, contractPlan.cwd, "untrusted", "0.177.3", false),
    );
    await client.start();
    const turning = client
      .turn(variant === "file-move" ? "file" : "execute", "approved test prompt")
      .catch((error: unknown) => error);
    await h.accepted();
    if (variant === "unexpected-command")
      h.emit({
        method: "item/started",
        params: {
          threadId: "thread",
          turnId: "turn",
          item: { id: "item", type: "commandExecution", command: "unexpected command" },
        },
      });
    else if (variant === "hook") h.emit({ method: "hook/started", params: {} });
    else if (variant === "invalid-decisions") {
      h.emit({
        method: "item/started",
        params: { threadId: "thread", turnId: "turn", item: probeItem(contractPlan.executeCommand) },
      });
      h.emit({
        id: 0,
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: "thread",
          turnId: "turn",
          itemId: "item",
          kind: "command",
          ...probeFields(contractPlan.executeCommand),
          availableDecisions: ["accept", "unexpected"],
        },
      });
    } else {
      h.emit({
        method: "item/started",
        params: {
          threadId: "thread",
          turnId: "turn",
          item: {
            id: "item",
            type: "fileChange",
            changes: [
              { path: contractPlan.filePath, diff: "approved", kind: { type: "update", move_path: "/outside" } },
            ],
          },
        },
      });
      h.emit({
        id: 0,
        method: "item/fileChange/requestApproval",
        params: { threadId: "thread", turnId: "turn", itemId: "item" },
      });
    }
    expect(await turning).toBeInstanceOf(Error);
    expect(h.writes.some((frame) => JSON.stringify(frame["result"]) === '{"decision":"accept"}')).toBe(false);
    await client.close();
  },
);

async function productionClient(h: ReturnType<typeof connectionFixture>) {
  const identity = h.connection.identity;
  const policy = CodexPolicy.from(
    identity,
    {
      validated: true,
      laneId: identity.laneId,
      connEpoch: identity.connEpoch,
      agentRealPath: h.connection.laneControl.agentRealPath,
    },
    { cwd: contractPlan.cwd, approvalPolicy: "untrusted" },
  );
  if (!policy.ok) throw new Error("fixture_policy_failed");
  const client = new ContractClient(
    h.connection,
    contractPlan,
    contractHash,
    policy.value,
    contractHash,
    await readinessFixture(h.connection.identity, contractPlan.cwd, "untrusted", "0.177.3", false),
  );
  await client.start();
  return client;
}
test.each([{ accepted: false }, { account: "gcp" }, { account: "apiKey" }, { matches: false }])(
  "contract requires approved routing, ChatGPT auth and a matching thread",
  async (patch) => {
    const h = connectionFixture();
    Object.assign(h.provider, patch);
    const result = await productionClient(h).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(Error);
    expect(h.writes.filter((frame) => frame["method"] === "config/read")).toEqual([
      { method: "config/read", id: "contract:provider", params: { includeLayers: false, cwd: contractPlan.cwd } },
    ]);
    if (!("matches" in patch)) expect(h.writes.some((f) => f["method"] === "thread/start")).toBe(false);
    expect(h.writes.some((f) => f["method"] === "turn/start")).toBe(false);
  },
);
test("a newly visible user skill prevents the next turn even without skills/changed", async () => {
  const h = connectionFixture();
  const client = await productionClient(h);
  h.controls.skills.push({ enabled: true, scope: "user", name: "synthetic" });
  const turning = client.turn("execute", "probe").catch((error: unknown) => error);
  const outcome = await Promise.race([turning, h.accepted().then(() => "turn written")]);
  expect(outcome).toEqual(new Error("contract_skills_isolation_failed"));
  expect(h.writes.at(-1)).toMatchObject({
    method: "skills/list",
    params: { cwds: [contractPlan.cwd], forceReload: true },
  });
  await client.close();
});
test("contract cancellation uses production supersede, interrupted item mapping and host fallback", async () => {
  const h = connectionFixture(),
    client = await productionClient(h);
  h.controls.commands = [77];
  const turning = client.turn("interrupt", "hold the approved probe");
  await h.accepted();
  h.emit({
    method: "item/started",
    params: {
      threadId: "thread",
      turnId: "turn",
      item: probeItem(contractPlan.interruptCommand),
    },
  });
  h.emit({
    id: 0,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread",
      turnId: "turn",
      itemId: "item",
      kind: "command",
      ...probeFields(contractPlan.interruptCommand),
    },
  });
  const report = await turning;
  expect(h.controls.superseded).toBe(1);
  expect(h.controls.kills).toBe(1);
  expect(report.approvals[0]?.resolution).toBe("cleared");
  expect(h.snapshot()?.requests[0]).toMatchObject({ state: "cleared", itemStatus: "interrupted" });
  expect(h.writes.some((frame) => frame["method"] === "thread/backgroundTerminals/clean")).toBe(true);
  await client.close();
});
test("contract obeys the production current-send gate and persists the refused response", async () => {
  const h = connectionFixture(),
    client = await productionClient(h);
  h.controls.current = false;
  const turning = client.turn("execute", "approved probe").catch((error: unknown) => error);
  await h.accepted();
  h.emit({
    method: "item/started",
    params: { threadId: "thread", turnId: "turn", item: probeItem(contractPlan.executeCommand) },
  });
  h.emit({
    id: "refused",
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread",
      turnId: "turn",
      itemId: "item",
      kind: "command",
      ...probeFields(contractPlan.executeCommand),
    },
  });
  expect(await turning).toBeInstanceOf(Error);
  expect(h.writes.some((frame) => frame["id"] === "refused")).toBe(false);
  await client.close();
  expect(h.snapshot()?.requests[0]).toMatchObject({
    state: "cleared",
    endReason: "abandoned_session_ended",
    refusedEffects: expect.any(Array),
  });
});
