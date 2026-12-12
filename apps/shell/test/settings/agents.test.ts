import { describe, expect, test } from "bun:test";

import { newId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  AgentsPage,
  submitAgentOptIn,
  submitSettingsUpdate,
  type AgentProjectionRow,
  type SettingsProjectionRow,
} from "../../src/settings/index.ts";
import { labelOf, StatusNowProvider } from "../../src/status/index.ts";
import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";

const NOW_ISO = "2026-12-10T14:30:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

function makeSettings(): SettingsProjectionRow {
  return {
    entity: "settings",
    id: "settings",
    version: 1,
    asOf: NOW_ISO,
    path: ["/opt/homebrew/bin", "/usr/local/bin"],
    proxy: { http: "http://127.0.0.1:7890", noProxy: ["localhost", "127.0.0.1"] },
    worktreeRoot: "/Users/owner/worktrees",
    laneRuntime: "/usr/local/bin/lane-host",
    terminalApp: "Terminal",
    notificationPermission: "authorized",
  };
}

function makeAgent(
  idBody: string,
  state: AgentProjectionRow["state"],
  overrides: {
    readonly label?: string;
    readonly cliVersion?: string | null;
  } = {},
): AgentProjectionRow {
  const cliVersion = overrides.cliVersion === undefined ? "0.98.4" : overrides.cliVersion;
  return {
    entity: "agent",
    id: newId("agent", { next: () => idBody }),
    version: 1,
    asOf: NOW_ISO,
    state,
    since: NOW_ISO,
    driver: "codex",
    label: overrides.label ?? "Codex",
    binaryPath: "/opt/homebrew/bin/codex",
    model: "o4-mini",
    ...(cliVersion !== null ? { cliVersion } : {}),
    pinnedVersions: ["0.98.x"],
    capabilities: {
      resume: true,
      cancel: true,
      approvalCoverage: ["exec", "write"],
      ownSandbox: true,
      structuredQuestions: true,
      rejectedToolEndsTurn: true,
    },
    coverageGaps: ["内置文件搜索工具不走逐条审批"],
  };
}

function makeClient() {
  const sent: OutboundCommandFrame[] = [];
  let seq = 0;
  const client = createCommandClient({
    sender: {
      sendCommand: (frame) => {
        sent.push(frame);
      },
    },
    clock: { now: () => NOW_ISO },
    ids: {
      next: () => {
        seq += 1;
        return `01ARZ3NDEKTSV4RRFFQ69G6A${String(seq).padStart(2, "0")}`;
      },
    },
  });
  client.onConnected(1);
  return { client, sent };
}

describe("settings: agents page", () => {
  test("renders all four readiness states, coverage gaps, guidance, and environment note", () => {
    const agents: readonly AgentProjectionRow[] = [
      makeAgent("01ARZ3NDEKTSV4RRFFQ69G6001", "ready", { label: "Codex 就绪" }),
      makeAgent("01ARZ3NDEKTSV4RRFFQ69G6002", "not_installed", {
        label: "Codex 未装",
        cliVersion: null,
      }),
      makeAgent("01ARZ3NDEKTSV4RRFFQ69G6003", "not_logged_in", { label: "Codex 登录" }),
      makeAgent("01ARZ3NDEKTSV4RRFFQ69G6004", "untested", {
        label: "Codex 新版",
        cliVersion: "0.99.1",
      }),
    ];

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => NOW_MS },
        createElement(AgentsPage, {
          agents,
          settings: makeSettings(),
          initialOptInAgentId: agents[3]?.id ?? null,
          onConfigure: () => undefined,
          onRecheck: () => undefined,
          onOptIn: () => undefined,
          onUpdateSettings: () => undefined,
        }),
      ),
    );

    expect(html).toContain(labelOf("agent.ready"));
    expect(html).toContain(labelOf("agent.not_installed"));
    expect(html).toContain(labelOf("agent.not_logged_in"));
    expect(html).toContain(labelOf("agent.untested"));
    expect(html).toContain("审批覆盖缺口");
    expect(html).toContain("内置文件搜索工具不走逐条审批");
    expect(html).toContain("没有在当前路径中找到可执行文件");
    expect(html).toContain("躬行不会读取其本地登录信息");
    expect(html).toContain('data-slot="agent-opt-in-dialog"');
    expect(html).toContain("确认使用未验证版本 0.99.1？");
    expect(html).toContain("0.98.x");
    expect(html).toContain(">仍然使用<");
    expect(html).toContain("修改仅对之后启动的任务生效");
  });

  test("opt-in sends one agent.optIn command and PATH/proxy save sends settings.update", async () => {
    const { client, sent } = makeClient();
    const instanceId = newId("agent", { next: () => "01ARZ3NDEKTSV4RRFFQ69G6004" });

    const optPromise = submitAgentOptIn(client, { instanceId, cliVersion: "0.99.1" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe("agent.optIn");
    expect(sent[0]?.args).toEqual({ instanceId, cliVersion: "0.99.1" });
    const cmd1 = sent[0]?.commandId ?? newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ69G6A01" });
    client.handleResult({
      type: "result",
      commandId: cmd1,
      ok: true,
      receipt: { commandId: cmd1, at: NOW_ISO, seq: 1, duplicate: false },
      value: {},
    });
    expect((await optPromise).ok).toBe(true);

    const envPromise = submitSettingsUpdate(client, {
      patch: {
        path: ["/opt/homebrew/bin", "/usr/local/bin"],
        proxy: { http: "http://127.0.0.1:7890", https: "http://127.0.0.1:7890" },
      },
    });
    expect(sent).toHaveLength(2);
    expect(sent[1]?.name).toBe("settings.update");
    expect(sent[1]?.args).toEqual({
      patch: {
        path: ["/opt/homebrew/bin", "/usr/local/bin"],
        proxy: { http: "http://127.0.0.1:7890", https: "http://127.0.0.1:7890" },
      },
    });
    const cmd2 = sent[1]?.commandId ?? newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ69G6A02" });
    client.handleResult({
      type: "result",
      commandId: cmd2,
      ok: true,
      receipt: { commandId: cmd2, at: NOW_ISO, seq: 2, duplicate: false },
      value: {},
    });
    expect((await envPromise).ok).toBe(true);
  });
});
