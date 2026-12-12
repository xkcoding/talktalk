import { expect } from "bun:test";

import { newId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { QuestionCardProjection } from "../../src/approval/index.ts";
import type {
  AgentProjectionRow,
  CredentialProjectionRow,
  RepoProjectionRow,
  SettingsProjectionRow,
  TemplateProjectionRow,
} from "../../src/settings/index.ts";
import { StatusNowProvider } from "../../src/status/index.ts";
import { checkCopy } from "../copy.test.ts";
import { REVIEW_NOW_ISO, REVIEW_NOW_MS } from "./fixtures.ts";

function decodeEntities(raw: string): string {
  return raw
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/**
 * Extract UI copy from rendered HTML, stripping raw data containers (code, pre, textarea, style, svg)
 * so shell commands, file paths, SHAs, and journal tails are treated as data rather than UI prose.
 */
function extractSurfaceCopy(html: string): string[] {
  const withoutData = html
    .replace(/<style[\s\S]*?<\/style>/giu, "")
    .replace(/<script[\s\S]*?<\/script>/giu, "")
    .replace(/<svg[\s\S]*?<\/svg>/giu, "")
    .replace(/<pre[\s\S]*?<\/pre>/giu, "")
    .replace(/<code[\s\S]*?<\/code>/giu, "")
    .replace(/<textarea[\s\S]*?<\/textarea>/giu, "");

  const items: string[] = [];

  for (const match of withoutData.matchAll(/\b(?:aria-label|placeholder)="([^"]*)"/giu)) {
    const value = decodeEntities(match[1] ?? "").trim();
    if (value.length > 0 && !/^[#/+\-−0-9a-zA-Z._:@/,\s()›·]+$/.test(value)) {
      items.push(value);
    }
  }

  const stripped = withoutData.replace(/<[^>]+>/gu, "\n");
  for (const part of stripped.split("\n")) {
    const value = decodeEntities(part).trim();
    if (value.length === 0 || value === "·" || value === "›" || value === "…" || value === "?") continue;
    // Skip pure identifiers, paths, version tags, URLs, numeric stats, or single-token technical labels.
    if (/^[#/+\-−0-9a-zA-Z._:@/,\s()←]+$/.test(value)) continue;
    items.push(value);
  }
  return items;
}

export function assertCleanSurface(name: string, html: string): void {
  const segments = extractSurfaceCopy(html);
  expect(segments.length).toBeGreaterThan(0);
  const violations = segments.flatMap((segment) =>
    checkCopy(segment).map((v) => ({
      surface: name,
      rule: v.rule,
      text: v.text,
      detail: v.detail,
    })),
  );
  expect(violations).toEqual([]);
}

export const REPO_ID = newId("repo", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8R01" });
export const TEMPLATE_ID = newId("template", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8T01" });
export const AGENT_ID = newId("agent", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8A01" });
export const CRED_ID = newId("cred", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8C01" });
export const TASK_ID = newId("task", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8K01" });
export const ATTEMPT_ID = newId("attempt", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8P01" });

export const SAMPLE_AGENT: AgentProjectionRow = {
  entity: "agent",
  id: AGENT_ID,
  version: 1,
  asOf: REVIEW_NOW_ISO,
  state: "untested",
  since: REVIEW_NOW_ISO,
  driver: "codex",
  label: "Codex",
  binaryPath: "/opt/homebrew/bin/codex",
  cliVersion: "0.99.1",
  pinnedVersions: ["0.98.x"],
  capabilities: {
    resume: true,
    cancel: true,
    approvalCoverage: ["exec", "write"],
    ownSandbox: true,
    structuredQuestions: true,
    rejectedToolEndsTurn: true,
  },
  coverageGaps: ["内置文件搜索不走逐条审批"],
};

export const SAMPLE_SETTINGS: SettingsProjectionRow = {
  entity: "settings",
  id: "settings",
  version: 1,
  asOf: REVIEW_NOW_ISO,
  path: ["/opt/homebrew/bin"],
  proxy: { http: "http://127.0.0.1:7890" },
  worktreeRoot: "/Users/owner/worktrees",
  laneRuntime: "/usr/local/bin/worker",
  terminalApp: "Terminal",
  notificationPermission: "authorized",
};

export const SAMPLE_REPO: RepoProjectionRow = {
  entity: "repo",
  id: REPO_ID,
  version: 1,
  asOf: REVIEW_NOW_ISO,
  path: "/Users/owner/code/talktalk",
  label: "示例仓库",
  defaultChecks: [{ id: "c1", argv: ["bun", "test"], source: "detected", sideEffects: "none" }],
  checksConfirmed: false,
};

export const SAMPLE_TEMPLATE: TemplateProjectionRow = {
  entity: "template",
  id: TEMPLATE_ID,
  version: 2,
  asOf: REVIEW_NOW_ISO,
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
  budget: { maxTurns: 40, maxFixRounds: 2, wallClockMs: 1_800_000 },
};

export const SAMPLE_CRED: CredentialProjectionRow = {
  entity: "credential",
  id: CRED_ID,
  version: 1,
  asOf: REVIEW_NOW_ISO,
  state: "valid",
  since: REVIEW_NOW_ISO,
  service: "npm",
  account: "owner",
  kind: "token",
  usedBy: [TEMPLATE_ID],
};

export function renderWithClock(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(StatusNowProvider, { value: () => REVIEW_NOW_MS }, node));
}

export const SAMPLE_QUESTION: QuestionCardProjection = {
  question: {
    entity: "question",
    id: newId("question", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8Q01" }),
    version: 1,
    asOf: REVIEW_NOW_ISO,
    state: "pending",
    since: REVIEW_NOW_ISO,
    taskId: TASK_ID,
    attemptId: ATTEMPT_ID,
    generation: 1,
    source: "tt_ask",
    text: "本次变更是否需要保留兼容路径？",
    options: [
      { id: "keep", label: "保留兼容" },
      { id: "drop", label: "直接移除" },
    ],
  },
  attentionId: newId("attention", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8N01" }),
  agentName: "Codex",
  agentMono: "Cx",
  laneLabel: "主工作区",
  changeId: "add-approval-relay",
};
