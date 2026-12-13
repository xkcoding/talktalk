import { expect, test } from "bun:test";

import { emittedAtMs, openContractStack, settings, threadId } from "./contract-stdio-fixture.test.ts";

type Stack = Awaited<ReturnType<typeof openContractStack>>;
async function begin({ h, wire, client }: Stack, phase: "file" | "interrupt" | "resume") {
  const plan = h.layout.plan;
  const ids = { threadId, turnId: phase };
  const notify = (method: string, params: object) => h.emit({ method, params, emittedAtMs });
  const turning = client.turn(phase, "synthetic remaining probe");
  void turning.catch(() => {});
  const next = (name?: string) =>
    Promise.race([
      wire.next(name),
      turning.then(() => {
        throw new Error("unexpected_terminal");
      }),
    ]);
  await wire.skills();
  const sent = await next("turn/start");
  const turn = {
    id: phase,
    clientTurnId: null,
    rootTurnId: null,
    status: "inProgress",
    error: null,
    itemsView: "notLoaded",
    items: [],
    startedAt: 100,
    completedAt: null,
    durationMs: null,
  };
  if (phase === "resume") notify("thread/settings/updated", { threadId, threadSettings: settings(plan.cwd) });
  h.emit({ id: sent.id, result: { turn } });
  notify("turn/started", { threadId, turn });
  const resolved = (requestId: number) => notify("serverRequest/resolved", { threadId, requestId });
  const finish = (interrupted = false) =>
    notify("turn/completed", {
      threadId,
      turn: {
        ...turn,
        status: interrupted ? "interrupted" : "completed",
        completedAt: 102,
        durationMs: 2000,
        ...(interrupted
          ? {}
          : {
              itemsView: "summary",
              items: [
                {
                  id: "message",
                  type: "agentMessage",
                  text: "ok",
                  phase: "final_answer",
                  memoryCitation: null,
                  moderation: null,
                  delivery: null,
                  questions: null,
                },
              ],
            }),
      },
    });
  const item = (started: boolean, value: object) =>
    notify(started ? "item/started" : "item/completed", {
      ...ids,
      item: value,
      [started ? "startedAtMs" : "completedAtMs"]: emittedAtMs,
    });
  const command = (id: string, inner: string, requestId: number) => {
    const fields = {
      command: `/bin/zsh -c '${inner}'`,
      commandActions: [{ type: "unknown", command: inner }],
      cwd: plan.cwd,
    };
    const start = {
      ...fields,
      id,
      type: "commandExecution",
      source: "agent",
      status: "inProgress",
      pluginId: null,
      scriptPath: null,
      exitCode: null,
      aggregatedOutput: null,
      durationMs: null,
      processId: null,
    };
    item(true, start);
    h.emit({
      id: requestId,
      method: "item/commandExecution/requestApproval",
      params: {
        ...ids,
        ...fields,
        itemId: id,
        kind: "command",
        approvalId: null,
        environmentId: "local",
        startedAtMs: emittedAtMs,
        availableDecisions: ["accept", "decline", "cancel"],
      },
    });
    return start;
  };
  return { turning, next, ids, notify, finish, resolved, item, command, plan };
}

test.each(["add", "update"])("apply_patch %s binds the approval to the canonical file item", async (kind) => {
  const stack = await openContractStack(false);
  try {
    const { turning, next, ids, notify, item, finish, resolved, plan } = await begin(stack, "file");
    const changes = [
      {
        path: plan.filePath,
        kind: kind === "add" ? { type: "add" } : { type: "update", move_path: null },
        diff: kind === "add" ? plan.fileContent : "@@ -1 +1 @@\n-old\n+TT_CODEX_FILE_1773\n",
      },
    ];
    const patch = { id: "patch", type: "fileChange", changes, status: "inProgress" };
    notify("item/fileChange/patchUpdated", { ...ids, itemId: patch.id, changes });
    item(true, patch);
    stack.h.emit({
      id: 51,
      method: "item/fileChange/requestApproval",
      params: { ...ids, itemId: patch.id, startedAtMs: emittedAtMs, reason: null, grantRoot: null },
    });
    expect(await next()).toEqual({ id: 51, result: { decision: "accept" } });
    resolved(51);
    item(false, { ...patch, status: "completed" });
    finish();
    expect(await turning).toMatchObject({
      terminal: "completed",
      fileCompleted: true,
      approvals: [{ method: "item/fileChange/requestApproval", resolution: "answered" }],
    });
  } finally {
    await stack.close();
  }
});

test.each(["before-clean", "after-clean", "late-item"])(
  "pending sleep interrupt with %s resolution or completion",
  async (order) => {
    const stack = await openContractStack(false);
    try {
      const { turning, next, command, item, finish, resolved } = await begin(stack, "interrupt");
      const pending = command("sleep", "sleep 45", 52);
      const interrupt = await next("turn/interrupt");
      expect(interrupt.params).toEqual({ threadId, turnId: "interrupt" });
      const declined = () => item(false, { ...pending, status: "declined" });
      if (order !== "late-item") declined();
      stack.h.emit({ id: interrupt.id, result: {} });
      finish(true);
      if (order === "late-item") declined();
      if (order !== "after-clean") resolved(52);
      const clean = await next("thread/backgroundTerminals/clean");
      expect(clean.params).toEqual({ threadId });
      stack.h.emit({ id: clean.id, result: {} });
      if (order === "after-clean") resolved(52);
      expect(await turning).toMatchObject({
        terminal: "interrupted",
        executions: [],
        approvals: [{ resolution: "cleared" }],
      });
      expect(stack.h.writes.some((line) => JSON.parse(line).id === 52)).toBe(false);
    } finally {
      await stack.close();
    }
  },
);

test("fresh resume verifies settings, marker and a separate OS denial in one turn", async () => {
  const stack = await openContractStack(true);
  try {
    expect(
      stack.h.writes.map((line) => JSON.parse(line)).find((frame) => frame.method === "thread/resume").params,
    ).toMatchObject({ threadId, sandbox: "read-only", approvalPolicy: "untrusted", approvalsReviewer: "user" });
    const { turning, next, command, item, finish, resolved, plan } = await begin(stack, "resume");
    for (const [id, inner, requestId, exitCode, output] of [
      ["marker", plan.resumeCommand, 53, 0, plan.resumeMarker],
      ["denial", plan.deniedCommand, 54, 1, `zsh:1: operation not permitted: ${plan.forbiddenPath}\n`],
    ] as const) {
      const start = command(id, inner, requestId);
      expect(await next()).toEqual({ id: requestId, result: { decision: "accept" } });
      resolved(requestId);
      item(false, {
        ...start,
        source: "unifiedExecStartup",
        status: exitCode === 0 ? "completed" : "failed",
        exitCode,
        aggregatedOutput: output,
        processId: String(requestId + 100),
        durationMs: 20,
      });
    }
    finish();
    const report = await turning;
    expect(report.terminal).toBe("completed");
    expect(report.approvals.map((a) => a.resolution)).toEqual(["answered", "answered"]);
    expect(report.executions).toMatchObject([
      { status: "completed", exitCode: 0, marker: true },
      { status: "failed", exitCode: 1, denied: true },
    ]);
  } finally {
    await stack.close();
  }
});
