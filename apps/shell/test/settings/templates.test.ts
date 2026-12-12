import { describe, expect, test } from "bun:test";

import { errorFrom, newId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  clampFixRounds,
  RepoTemplatesPage,
  submitTemplateSave,
  TEMPLATES_EMPTY_POEM,
  TEMPLATES_EMPTY_SOURCE,
  type AgentProjectionRow,
  type RepoProjectionRow,
  type TemplateProjectionRow,
} from "../../src/settings/index.ts";
import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";

const NOW_ISO = "2026-12-10T14:30:00.000Z";
const REPO_ID = newId("repo", { next: () => "01ARZ3NDEKTSV4RRFFQ69G6R01" });
const TEMPLATE_ID = newId("template", { next: () => "01ARZ3NDEKTSV4RRFFQ69G6T01" });
const AGENT_ID = newId("agent", { next: () => "01ARZ3NDEKTSV4RRFFQ69G6A01" });
const CRED_ID = newId("cred", { next: () => "01ARZ3NDEKTSV4RRFFQ69G6C01" });

const SAMPLE_REPO: RepoProjectionRow = {
  entity: "repo",
  id: REPO_ID,
  version: 1,
  asOf: NOW_ISO,
  path: "/Users/owner/code/talktalk",
  label: "talktalk",
  defaultChecks: [{ id: "chk-1", argv: ["bun", "run", "check:fast"], source: "detected", sideEffects: "none" }],
  checksConfirmed: true,
};

const SAMPLE_TEMPLATE: TemplateProjectionRow = {
  entity: "template",
  id: TEMPLATE_ID,
  version: 3,
  asOf: NOW_ISO,
  repoId: REPO_ID,
  taskKind: "change",
  scope: {
    readPaths: ["/Users/owner/code/talktalk"],
    writePaths: ["/Users/owner/code/talktalk/apps"],
    exec: { allow: [["git", "status"]], deny: [["rm", "-rf"]] },
    prefixAllowlist: [["git", "diff"]],
    network: { hosts: ["registry.npmjs.org"], methods: ["GET"] },
    secrets: [{ credentialId: CRED_ID, envName: "NPM_TOKEN" }],
  },
  budget: {
    maxTurns: 40,
    maxFixRounds: 2,
    wallClockMs: 1_800_000,
  },
};

const SAMPLE_AGENT: AgentProjectionRow = {
  entity: "agent",
  id: AGENT_ID,
  version: 1,
  asOf: NOW_ISO,
  state: "ready",
  since: NOW_ISO,
  driver: "codex",
  label: "Codex",
  binaryPath: "/opt/homebrew/bin/codex",
  pinnedVersions: ["0.98.x"],
  capabilities: {
    resume: true,
    cancel: true,
    approvalCoverage: ["exec", "write"],
    ownSandbox: true,
    structuredQuestions: true,
    rejectedToolEndsTurn: true,
  },
  coverageGaps: [],
};

describe("settings: repo templates editor", () => {
  test("clamps fix rounds to 2 with explanation, keeps external effects non-editable, shows versioning note and credential injection confirmation", () => {
    const clamped = clampFixRounds(3);
    expect(clamped.value).toBe(2);
    expect(clamped.clamped).toBe(true);
    expect(clamped.reason).toContain("最多为 2 轮");

    const html = renderToStaticMarkup(
      createElement(RepoTemplatesPage, {
        repos: [SAMPLE_REPO],
        templates: [SAMPLE_TEMPLATE],
        agents: [SAMPLE_AGENT],
        credentials: [{ id: CRED_ID, label: "npm · xkcoding" }],
        worktreeRoot: "/Users/owner/worktrees",
        initialFixRoundsInput: 3,
        initialPendingInjection: { credentialId: CRED_ID, envName: "SENTRY_AUTH_TOKEN" },
        onSaveTemplate: () => undefined,
      }),
    );

    expect(html).toContain("talktalk");
    expect(html).toContain("v3");
    expect(html).toContain("已在执行中的任务保留启动时的模板版本");
    expect(html).toContain('data-slot="fix-rounds-cap-reason"');
    expect(html).toContain("最多为 2 轮");

    // External effects section has zero interactive input controls.
    const externalMatch = /data-slot="external-effects-readonly"[\s\S]*?<\/section>/.exec(html);
    expect(externalMatch).not.toBeNull();
    const externalSection = externalMatch?.[0] ?? "";
    expect(externalSection).toContain("push");
    expect(externalSection).toContain("merge");
    expect(externalSection).toContain("send");
    expect(externalSection).not.toMatch(/<(?:input|select|textarea)\b/);

    // Credential injection confirmation restates name and env var; entries are revocable.
    expect(html).toContain("NPM_TOKEN ← npm · xkcoding");
    expect(html).toContain('data-testid="revoke-secret-NPM_TOKEN"');
    expect(html).toContain('data-slot="credential-injection-confirm"');
    expect(html).toContain("SENTRY_AUTH_TOKEN");
    expect(html).toContain("npm · xkcoding");
    expect(html).toContain(">确认注入<");
  });

  test("surfaces core rejection of bun in prefix allowlist as the cause and rejects save", async () => {
    const sent: OutboundCommandFrame[] = [];
    const client = createCommandClient({
      sender: {
        sendCommand: (frame) => {
          sent.push(frame);
        },
      },
      clock: { now: () => NOW_ISO },
      ids: { next: () => "01ARZ3NDEKTSV4RRFFQ69G6S01" },
    });
    client.onConnected(1);

    const savePromise = submitTemplateSave(client, {
      template: {
        templateId: TEMPLATE_ID,
        repoId: REPO_ID,
        taskKind: "change",
        scope: {
          ...SAMPLE_TEMPLATE.scope,
          prefixAllowlist: [["bun"]],
        },
        budget: SAMPLE_TEMPLATE.budget,
      },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe("template.save");

    const rejection = errorFrom("invalid_args", "bun 不能加入前缀白名单", {
      details: { field: "template.scope.prefixAllowlist" },
    });
    const cmdId = sent[0]?.commandId ?? newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ69G6S01" });
    client.handleResult({
      type: "result",
      commandId: cmdId,
      ok: false,
      error: rejection,
    });

    const outcome = await savePromise;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      const errorHtml = renderToStaticMarkup(
        createElement(RepoTemplatesPage, {
          repos: [SAMPLE_REPO],
          templates: [SAMPLE_TEMPLATE],
          agents: [SAMPLE_AGENT],
          credentials: [{ id: CRED_ID, label: "npm · xkcoding" }],
          worktreeRoot: "/Users/owner/worktrees",
          validationError: outcome.error,
          onSaveTemplate: () => undefined,
        }),
      );
      expect(errorHtml).toContain('data-slot="template-validation-error"');
      expect(errorHtml).toContain("bun 不能加入前缀白名单");
      expect(errorHtml).toContain("解释器命令不能加入前缀白名单");
    }
  });

  test("renders empty-state poem when no repos exist", () => {
    const html = renderToStaticMarkup(
      createElement(RepoTemplatesPage, {
        repos: [],
        templates: [],
        agents: [SAMPLE_AGENT],
        credentials: [],
        worktreeRoot: "/Users/owner/worktrees",
        onAddRepo: () => undefined,
        onSaveTemplate: () => undefined,
      }),
    );
    expect(html).toContain(TEMPLATES_EMPTY_POEM);
    expect(html).toContain(TEMPLATES_EMPTY_SOURCE);
    expect(html).toContain("添加仓库");
  });
});
