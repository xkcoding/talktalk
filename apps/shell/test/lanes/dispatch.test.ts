import { describe, expect, test } from "bun:test";

import { newId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  DispatchSheet,
  submitTaskDispatch,
  type DispatchAgentOption,
  type DispatchPreflightResult,
  type DispatchRepoOption,
  type DispatchTemplateOption,
} from "../../src/lanes/index.ts";
import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";

function fixedId<K extends "repo" | "agent" | "template">(prefix: K, n: number) {
  return newId(prefix, { next: () => `01ARZ3NDEKTSV4RRFFQ71B${String(n).padStart(4, "0")}` });
}

const REPO_ID = fixedId("repo", 1);
const AGENT_ID = fixedId("agent", 1);
const TEMPLATE_ID = fixedId("template", 1);

const BASE_REPO: DispatchRepoOption = {
  id: REPO_ID,
  label: "talktalk",
  checksConfirmed: true,
  defaultChecks: [
    { id: "chk-1", argv: ["bun", "run", "check:fast"], source: "detected", sideEffects: "none" },
    { id: "chk-2", argv: ["bun", "run", "deploy:preview"], source: "detected", sideEffects: "external" },
  ],
};

const BASE_AGENT: DispatchAgentOption = {
  id: AGENT_ID,
  label: "Codex",
  state: "ready",
  cliVersion: "0.98.2",
  coverageGaps: ["新文件写入（代理未拦截）"],
};

const BASE_TEMPLATE: DispatchTemplateOption = {
  id: TEMPLATE_ID,
  repoId: REPO_ID,
  label: "默认变更模板",
  credentialRefs: [{ envName: "NPM_TOKEN", credentialName: "npm · xkcoding" }],
  coverageGaps: ["工作区外只读命令"],
};

describe("DispatchSheet preflight, coverage gaps, credentials, first-dispatch checks, and single command", () => {
  test.each<readonly [string, DispatchPreflightResult, boolean]>([
    [
      "invalid change",
      { ok: false, code: "invalid_change", reason: "OpenSpec 校验未通过：缺少必填的验证命令。" },
      true,
    ],
    [
      "no ready instance",
      { ok: false, code: "no_ready_instance", reason: "当前没有就绪的编码代理实例，请先在设置中完成检查。" },
      true,
    ],
    ["active lane", { ok: false, code: "active_lane", reason: "该变更已有正在执行的任务，不能重复派发。" }, true],
    ["clean", { ok: true }, false],
  ])("preflight fixture (%s) renders reason and gates dispatch button", (_name, preflight, expectDisabled) => {
    const html = renderToStaticMarkup(
      createElement(DispatchSheet, {
        repos: [BASE_REPO],
        changes: ["shell-lanes-approvals"],
        agents: [BASE_AGENT],
        templates: [BASE_TEMPLATE],
        preflight,
        onDispatch: () => undefined,
      }),
    );

    if (!preflight.ok) {
      expect(html).toContain('data-testid="dispatch-preflight-refusal"');
      expect(html).toContain(preflight.reason);
    } else {
      expect(html).not.toContain('data-testid="dispatch-preflight-refusal"');
    }

    if (expectDisabled) {
      expect(html).toMatch(/data-testid="dispatch-submit"[^>]*aria-disabled="true"/);
      expect(html).toMatch(/data-testid="dispatch-submit"[^>]*tabindex="0"/);
    } else {
      expect(html).toContain('data-testid="dispatch-submit"');
      expect(html).not.toMatch(/data-testid="dispatch-submit"[^>]*aria-disabled="true"/);
    }
  });

  test("lists coverage gaps and credential names (never values) and requires first-dispatch default-check confirmation", () => {
    const unconfirmedRepo: DispatchRepoOption = { ...BASE_REPO, checksConfirmed: false };
    const html = renderToStaticMarkup(
      createElement(DispatchSheet, {
        repos: [unconfirmedRepo],
        changes: ["shell-lanes-approvals"],
        agents: [BASE_AGENT],
        templates: [BASE_TEMPLATE],
        preflight: { ok: true },
        onDispatch: () => undefined,
        onConfirmChecks: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="dispatch-coverage-gaps"');
    expect(html).toContain("新文件写入（代理未拦截）");
    expect(html).toContain("工作区外只读命令");
    expect(html).toContain('data-testid="dispatch-credentials"');
    expect(html).toContain("NPM_TOKEN");
    expect(html).toContain("npm · xkcoding");
    expect(html).toContain('data-testid="dispatch-first-checks"');
    expect(html).toContain("bun run check:fast");
    expect(html).toContain("确认默认检查");
    expect(html).toMatch(/data-testid="dispatch-submit"[^>]*aria-disabled="true"/);
  });

  test("double-clicking dispatch sends exactly one task.dispatch command with one commandId", () => {
    const sent: OutboundCommandFrame[] = [];
    let counter = 1;
    const client = createCommandClient({
      sender: { sendCommand: (frame) => sent.push(frame) },
      ids: { next: () => `01ARZ3NDEKTSV4RRFFQ71C${String(counter++).padStart(4, "0")}` },
      clock: { now: () => "2026-12-10T14:32:00.000Z" },
    });
    client.onConnected(1);

    const args = {
      repoId: REPO_ID,
      kind: "change" as const,
      changeId: "shell-lanes-approvals",
      instanceId: AGENT_ID,
      templateId: TEMPLATE_ID,
    };

    const p1 = submitTaskDispatch(client, args);
    const p2 = submitTaskDispatch(client, args);

    expect(p1).toBe(p2);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe("task.dispatch");
    expect(client.pendingIds()).toHaveLength(1);
  });
});
