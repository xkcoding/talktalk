import { expect, test } from "bun:test";

import { drive } from "../../kernel/fakes.ts";
import { emittedAtMs, openContractStack, threadId } from "./contract-stdio-fixture.test.ts";

const invalid = {
  userShell: { source: "userShell" },
  interaction: { source: "unifiedExecInteraction" },
  plugin: { pluginId: "plugin" },
  script: { scriptPath: "script" },
  itemId: { id: "other" },
  cwd: { cwd: "/other" },
  command: { command: "printf TT_CODEX_INITIAL_1773" },
  actions: { commandActions: [] },
};
type Variant = "run7" | "agent" | "orphan" | "turnId" | "started" | "approval" | keyof typeof invalid;
async function replay(variant: Variant) {
  const { h, client, wire, close } = await openContractStack(false);
  try {
    const phase = client.turn("execute", "synthetic run 7");
    const outcome = phase.then(
      (report) => report.terminal,
      (e: Error) => e.message,
    );
    await wire.skills();
    const sent = await wire.next("turn/start");
    const turn = { id: "turn", status: "inProgress", items: [] };
    const ids = { threadId, turnId: turn.id };
    const notify = (method: string, params: object) => h.emit({ method, emittedAtMs, params });
    h.emit({ id: sent.id, result: { turn } });
    notify("turn/started", { threadId, turn });
    const fields = {
      cwd: h.layout.plan.cwd,
      command: "/bin/zsh -c 'printf TT_CODEX_INITIAL_1773'",
      commandActions: [{ type: "unknown", command: "printf TT_CODEX_INITIAL_1773" }],
    };
    const item = {
      type: "commandExecution",
      id: "exec",
      ...fields,
      status: "inProgress",
      source: variant === "started" ? "unifiedExecStartup" : "agent",
      pluginId: null,
      scriptPath: null,
      processId: null,
      exitCode: null,
      aggregatedOutput: null,
      durationMs: null,
    };
    const active = (activeFlags: string[]) =>
      notify("thread/status/changed", { threadId, status: { type: "active", activeFlags } });
    if (variant !== "orphan") {
      notify("item/started", { ...ids, item, startedAtMs: emittedAtMs });
      if (variant === "started") {
        expect(await outcome).toBe("contract_connection_failed");
        await drive(h.ports.time, h.exited);
        return;
      }
      active(["waitingOnApproval"]);
      h.emit({
        method: "item/commandExecution/requestApproval",
        id: 42,
        params: {
          ...ids,
          itemId: item.id,
          ...fields,
          kind: "command",
          environmentId: "local",
          approvalId: null,
          startedAtMs: emittedAtMs,
          availableDecisions: ["accept", "decline", "cancel"],
          ...(variant === "approval" ? { source: "unifiedExecStartup" } : {}),
        },
      });
      if (variant === "approval") {
        expect(await wire.next(undefined)).toEqual({ id: 42, result: { decision: "decline" } });
        expect(await outcome).toBe("contract_connection_failed");
        return;
      }
      expect(await wire.next(undefined)).toEqual({ id: 42, result: { decision: "accept" } });
      notify("serverRequest/resolved", { threadId, requestId: 42 });
      active([]);
    }
    const completed = {
      ...item,
      status: "completed",
      source: variant === "agent" ? "agent" : "unifiedExecStartup",
      exitCode: 0,
      aggregatedOutput: "TT_CODEX_INITIAL_1773",
      processId: "90370",
      durationMs: 43,
      ...Object.entries(invalid).find(([name]) => name === variant)?.[1],
    };
    notify("item/completed", {
      ...ids,
      turnId: variant === "turnId" ? "other" : turn.id,
      item: completed,
      completedAtMs: emittedAtMs,
    });
    const last = {
      inputTokens: 9,
      outputTokens: 2,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: 11,
    };
    notify("thread/tokenUsage/updated", { ...ids, tokenUsage: { last, total: last, modelContextWindow: null } });
    notify("account/rateLimits/updated", {
      rateLimits: {
        limitId: null,
        limitName: null,
        normalModelSlug: null,
        primary: null,
        secondary: null,
        credits: null,
        individualLimit: null,
        spendControlReached: null,
        planType: null,
        rateLimitReachedType: null,
      },
    });
    notify("turn/completed", { threadId, turn: { ...turn, status: "completed", error: null } });
    if (variant !== "run7" && variant !== "agent") {
      expect(await outcome).toBe("contract_connection_failed");
      await drive(h.ports.time, h.exited);
      return;
    }
    expect(await outcome).toBe("completed");
    const report = await phase;
    expect(report.approvals[0]?.resolution).toBe("answered");
    expect(report.executions).toEqual([
      { itemId: item.id, command: item.command, status: "completed", exitCode: 0, marker: true, denied: false },
    ]);
  } finally {
    await close();
  }
}
for (const variant of [
  "run7",
  "agent",
  "orphan",
  "turnId",
  "started",
  "approval",
  "userShell",
  "interaction",
  "plugin",
  "script",
  "itemId",
  "cwd",
  "command",
  "actions",
] as const)
  test(`bound command completion through C7: ${variant}`, () => replay(variant));
