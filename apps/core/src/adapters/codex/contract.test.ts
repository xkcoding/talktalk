import { expect, test } from "bun:test";

import { acceptContract } from "./contract-acceptance.ts";
import { ContractClient } from "./contract-client.ts";
import type { ContractPhase, PhaseEvidence } from "./contract-evidence.ts";
import {
  acceptedFacts,
  connectionFixture,
  contractHash,
  contractPlan,
  evidenceFixture,
  probeFields,
  probeItem,
} from "./contract-fixture.test.ts";
import { validateContractPlan } from "./contract-run.ts";
import { contractMain } from "./contract-runner.ts";
import { CodexPolicy } from "./policy.ts";
import { readinessFixture } from "./readiness-fixture.test.ts";

test("synthetic evidence passes only when both execution observations and all contract gates exist", () => {
  expect(() => acceptContract(acceptedFacts(), contractPlan, contractHash)).not.toThrow();
});
test.each([
  "version",
  "binary",
  "profile",
  "pid",
  "isolation",
  "file",
  "target",
  "phase",
  "epoch",
  "thread",
  "hook",
  "terminal",
  "execute",
  "resume",
  "denied",
  "command-approval",
  "file-approval",
  "cleared",
  "interrupted-execution",
])("real acceptance rejects missing or invalid %s evidence", (variant) => {
  const facts = acceptedFacts();
  const change = (phase: ContractPhase, patch: Partial<PhaseEvidence>) =>
    facts.phases.map((entry) => (entry.phase === phase ? Object.assign({}, entry, patch) : entry));
  const bad = {
    ...facts,
    ...(variant === "version" ? { version: "codex-cli 0.174.0" } : {}),
    ...(variant === "binary" ? { binarySha256: "b".repeat(64) } : {}),
    ...(variant === "profile" ? { profileSha256: "invalid" } : {}),
    ...(variant === "pid" ? { resumedPid: facts.initialPid } : {}),
    ...(variant === "isolation" ? { isolationChecks: 3 } : {}),
    ...(variant === "file" ? { fileMatches: false } : {}),
    ...(variant === "target" ? { forbiddenAfter: "b".repeat(64) } : {}),
    ...(variant === "phase" ? { phases: facts.phases.slice(0, 3) } : {}),
    ...(variant === "epoch"
      ? { phases: change("resume", { identity: { threadId: "thread", epoch: 1, profileSha256: contractHash } }) }
      : {}),
    ...(variant === "thread"
      ? { phases: change("resume", { identity: { threadId: "other", epoch: 2, profileSha256: contractHash } }) }
      : {}),
    ...(variant === "hook" ? { phases: change("execute", { isolationViolations: 1 }) } : {}),
    ...(variant === "terminal" ? { phases: change("execute", { terminal: undefined }) } : {}),
    ...(variant === "execute" ? { phases: change("execute", { executions: [] }) } : {}),
    ...(variant === "resume" ? { phases: change("resume", { executions: [] }) } : {}),
    ...(variant === "denied"
      ? {
          phases: change("resume", {
            executions: facts.phases[3]?.executions.filter((item) => item.exitCode === 0) ?? [],
          }),
        }
      : {}),
    ...(variant === "command-approval" ? { phases: change("execute", { approvals: [] }) } : {}),
    ...(variant === "file-approval" ? { phases: change("file", { approvals: [] }) } : {}),
    ...(variant === "cleared" ? { phases: change("interrupt", { approvals: [] }) } : {}),
    ...(variant === "interrupted-execution"
      ? { phases: change("interrupt", { executions: facts.phases[0]?.executions ?? [] }) }
      : {}),
  };
  expect(() => acceptContract(bad, contractPlan, contractHash)).toThrow();
});
test("typed response mismatch is cleared, never answered, and model prose is not execution", () => {
  const h = evidenceFixture("execute");
  h.request();
  h.answer("0");
  h.resolved();
  h.receive({
    method: "item/agentMessage/delta",
    params: { threadId: "thread", delta: "synthetic-secret: command succeeded" },
  });
  h.terminal();
  const report = h.evidence.report();
  expect(report.approvals[0]?.resolution).toBe("cleared");
  expect(report.executions).toEqual([]);
  expect(JSON.stringify(report)).not.toContain("synthetic-secret");
});
test("late answer after clear and unresolved approval are rejected", () => {
  const h = evidenceFixture("interrupt");
  h.request();
  expect(() => h.evidence.report()).toThrow("contract_approval_unresolved");
  h.resolved();
  expect(() => h.answer()).toThrow("contract_late_or_duplicate_answer");
});
test.each([{}, { TT_REAL_AGENTS: "1", CI: "1" }, { TT_REAL_AGENTS: "1" }])(
  "CLI refuses before importing any host when authorization is incomplete",
  async (env) => {
    const failed = await contractMain(["--check"], env).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
  },
);
test.each(["--check", "--record"])(
  "CLI %s refuses a missing real host even with other approval inputs",
  async (mode) => {
    const failed = await contractMain([mode], {
      TT_REAL_AGENTS: "1",
      TT_CODEX_CONTRACT_APPROVAL: "synthetic-guard-test",
      TT_CODEX_CONTRACT_HOST_SHA256: contractHash,
    }).catch((error: unknown) => error);
    expect(failed).toEqual(new Error("contract_host_and_approval_required"));
  },
);
test("contract paths and independent denial target stay inside the authorized workspace", () => {
  expect(() => validateContractPlan(contractPlan, "/workspace")).not.toThrow();
  for (const patch of [
    { cwd: "/outside" },
    { forbiddenPath: "/outside/target" },
    { filePath: "/workspace/other" },
    { forbiddenPath: contractPlan.filePath },
  ])
    expect(() => validateContractPlan({ ...contractPlan, ...patch }, "/workspace")).toThrow();
});

test.each([0, -1, 1.5, Infinity, 2 ** 31])("rejects invalid phase deadlines (%s)", (execute) => {
  const plan = { ...contractPlan, phaseTimeoutMs: { execute } };
  expect(() => validateContractPlan(plan, "/workspace")).toThrow("contract_phase_timeout_invalid");
});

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
