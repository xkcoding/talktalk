import { expect } from "bun:test";

import { drive } from "../../kernel/fakes.ts";
import { ContractClient } from "./contract-client.ts";
import { CodexPolicy } from "./policy.ts";
import { readinessFixture } from "./readiness-fixture.test.ts";
import { realBridgeFixture } from "./real-host-fixture.test.ts";
import { reportedSettings, reportedThread } from "./settings-fixture.test.ts";

// Real C7 records and durable write receipts with a synthetic child and process table.
export type Bridge = Awaited<ReturnType<typeof realBridgeFixture>>;
export const threadId = "contract-thread";
export const emittedAtMs = 1796893203475;
export const settings = (cwd: string) => ({
  ...reportedSettings,
  cwd,
  approvalPolicy: "untrusted",
  environments: [{ environmentId: "local", cwd, runtimeWorkspaceRoots: [cwd] }],
  sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" },
});
export function fakeStdio(h: Bridge) {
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
        thread: {
          ...reportedThread.thread,
          id: threadId,
          cwd,
          environments: snapshot.environments,
          ...(resume
            ? {
                turns: [
                  {
                    id: "old",
                    clientTurnId: null,
                    rootTurnId: null,
                    status: "interrupted",
                    error: null,
                    itemsView: "full",
                    startedAt: 100,
                    completedAt: 102,
                    durationMs: 2000,
                    items: [
                      {
                        id: "old-message",
                        type: "agentMessage",
                        text: "prior output",
                        phase: null,
                        memoryCitation: null,
                        moderation: null,
                        delivery: null,
                        questions: null,
                      },
                    ],
                  },
                ],
              }
            : {}),
        },
        ...(resume
          ? {
              collaborationMode: snapshot.collaborationMode,
              initialTurnsPage: null,
              turnsBackwardsCursor: null,
              itemsBackwardsCursor: null,
            }
          : {}),
      });
      if (resume) {
        const last = {
          inputTokens: 6,
          outputTokens: 3,
          totalTokens: 9,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          reasoningOutputTokens: 0,
        };
        h.emit({
          method: "thread/tokenUsage/updated",
          emittedAtMs,
          params: { threadId, turnId: "old", tokenUsage: { total: last, last, modelContextWindow: null } },
        });
      }
      await discovery();
    },
  };
}

export async function openContractStack(resume: boolean) {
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
  try {
    const [started] = await Promise.all([client.start(resume ? threadId : undefined), wire.open(resume)]);
    expect(started).toBe(threadId);

    return {
      h,
      wire,
      client,
      close: async () => {
        await drive(h.ports.time, client.close());
        await h.close();
      },
    };
  } catch (error) {
    await h.close();
    throw error;
  }
}
