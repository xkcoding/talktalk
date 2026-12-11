import { describe, expect, test } from "bun:test";

import { newId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ApprovalCard, ApprovalQueue, QuestionCard, type QuestionCardProjection } from "../../src/approval/index.ts";
import {
  DispatchSheet,
  LaneDetail,
  LanesBoard,
  NeedsYou,
  TerminalTaskCard,
  type AttentionProjectionRow,
  type StepProjectionRow,
} from "../../src/lanes/index.ts";
import {
  AwaitingMergeView,
  DiscardDialog,
  EvidenceChecklist,
  FinalizeView,
  ReviewScreen,
  SendBackPanel,
  UnknownOutcomeView,
  VirtualizedDiff,
} from "../../src/review/index.ts";
import {
  AgentsPage,
  CredentialsPage,
  RepoTemplatesPage,
  SettingsScreen,
  type AgentProjectionRow,
  type CredentialProjectionRow,
  type RepoProjectionRow,
  type SettingsProjectionRow,
  type TemplateProjectionRow,
} from "../../src/settings/index.ts";
import { StatusNowProvider } from "../../src/status/index.ts";
import { makeApprovalProjection } from "../approval/fixtures.ts";
import { checkCopy } from "../copy.test.ts";
import { makeTaskBoardItem } from "../lanes/fixtures.ts";
import { CANDIDATE_SHA_A, makeEvidenceBundle, REVIEW_NOW_ISO, REVIEW_NOW_MS } from "./fixtures.ts";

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

function assertCleanSurface(name: string, html: string): void {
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

const REPO_ID = newId("repo", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8R01" });
const TEMPLATE_ID = newId("template", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8T01" });
const AGENT_ID = newId("agent", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8A01" });
const CRED_ID = newId("cred", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8C01" });
const TASK_ID = newId("task", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8K01" });
const ATTEMPT_ID = newId("attempt", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8P01" });

const SAMPLE_AGENT: AgentProjectionRow = {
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

const SAMPLE_SETTINGS: SettingsProjectionRow = {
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

const SAMPLE_REPO: RepoProjectionRow = {
  entity: "repo",
  id: REPO_ID,
  version: 1,
  asOf: REVIEW_NOW_ISO,
  path: "/Users/owner/code/talktalk",
  label: "示例仓库",
  defaultChecks: [{ id: "c1", argv: ["bun", "test"], source: "detected", sideEffects: "none" }],
  checksConfirmed: false,
};

const SAMPLE_TEMPLATE: TemplateProjectionRow = {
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

const SAMPLE_CRED: CredentialProjectionRow = {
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

function renderWithClock(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(StatusNowProvider, { value: () => REVIEW_NOW_MS }, node));
}

describe("C14 work surfaces copy check (voice.md)", () => {
  test("approval card, approval queue, and question card pass voice.md", () => {
    const approval = makeApprovalProjection({
      state: "pending",
      agentName: "Codex",
      laneLabel: "主工作区",
      changeId: "add-approval-relay",
    });
    assertCleanSurface(
      "ApprovalCard",
      renderWithClock(
        createElement(ApprovalCard, {
          projection: approval,
          onCommand: () => undefined,
        }),
      ),
    );

    assertCleanSurface(
      "ApprovalQueue",
      renderWithClock(
        createElement(ApprovalQueue, {
          items: [approval],
          onCommand: () => undefined,
        }),
      ),
    );

    const question: QuestionCardProjection = {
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
    assertCleanSurface(
      "QuestionCard",
      renderWithClock(
        createElement(QuestionCard, {
          projection: question,
          onCommand: () => undefined,
        }),
      ),
    );
  });

  test("lanes board, empty board, dispatch sheet, lane detail, needs-you, and terminal card pass voice.md", () => {
    const taskItem = makeTaskBoardItem({
      state: "awaiting_review",
      repoLabel: "示例仓库",
      agentName: "Codex",
      changeId: "add-approval-relay",
    });

    assertCleanSurface(
      "LanesBoard",
      renderWithClock(
        createElement(LanesBoard, {
          items: [taskItem],
          onOpenTask: () => undefined,
          onDispatch: () => undefined,
        }),
      ),
    );

    assertCleanSurface(
      "LanesBoard(empty)",
      renderWithClock(
        createElement(LanesBoard, {
          items: [],
          onOpenTask: () => undefined,
          onDispatch: () => undefined,
        }),
      ),
    );

    assertCleanSurface(
      "DispatchSheet",
      renderWithClock(
        createElement(DispatchSheet, {
          repos: [
            {
              id: REPO_ID,
              label: "示例仓库",
              checksConfirmed: false,
              defaultChecks: [{ id: "c1", argv: ["bun", "test"], source: "detected", sideEffects: "none" }],
            },
          ],
          changes: ["add-approval-relay"],
          agents: [
            {
              id: AGENT_ID,
              label: "Codex",
              state: "ready",
              cliVersion: "0.98.4",
              coverageGaps: ["内置文件搜索不走逐条审批"],
            },
          ],
          templates: [
            {
              id: TEMPLATE_ID,
              repoId: REPO_ID,
              label: "标准模板",
              credentialRefs: [{ envName: "NPM_TOKEN", credentialName: "示例密钥" }],
              coverageGaps: [],
            },
          ],
          preflight: { ok: true },
          onDispatch: () => undefined,
          onCancel: () => undefined,
        }),
      ),
    );

    const step: StepProjectionRow = {
      entity: "step",
      id: newId("step", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8S01" }),
      version: 1,
      asOf: REVIEW_NOW_ISO,
      state: "done",
      since: REVIEW_NOW_ISO,
      taskId: taskItem.task.id,
      attemptId: taskItem.task.attemptId,
      generation: 1,
      ordinal: 1,
      title: "运行快速校验",
    };

    assertCleanSurface(
      "LaneDetail",
      renderWithClock(
        createElement(LaneDetail, {
          task: taskItem.task,
          repoLabel: "示例仓库",
          agentName: "Codex",
          steps: [step],
          onBack: () => undefined,
          onOpenLane: () => undefined,
          onCancelTask: () => undefined,
        }),
      ),
    );

    const attention: AttentionProjectionRow = {
      entity: "attention",
      id: newId("attention", { next: () => "01ARZ3NDEKTSV4RRFFQ69G8N02" }),
      version: 1,
      asOf: REVIEW_NOW_ISO,
      kind: "review",
      origin: { taskId: taskItem.task.id, attemptId: taskItem.task.attemptId, generation: 1 },
      subject: { entity: "task", id: taskItem.task.id },
      question: "请验收当前变更",
      options: [],
      dedupeKey: "review:1",
      state: "open",
      since: REVIEW_NOW_ISO,
    };

    assertCleanSurface(
      "NeedsYou",
      renderWithClock(
        createElement(NeedsYou, {
          coreCount: 1,
          items: [attention],
          onOpenRoute: () => undefined,
        }),
      ),
    );

    const failedItem = makeTaskBoardItem({
      state: "failed",
      reason: "tests",
      repoLabel: "示例仓库",
      agentName: "Codex",
    });
    assertCleanSurface(
      "TerminalTaskCard",
      renderWithClock(
        createElement(TerminalTaskCard, {
          task: failedItem.task,
          onRetry: () => undefined,
          onDiscard: () => undefined,
        }),
      ),
    );
  });

  test("review, diff, send-back, discard, finalize, merge, and unknown-outcome views pass voice.md", () => {
    const taskItem = makeTaskBoardItem({
      state: "awaiting_review",
      repoLabel: "示例仓库",
      agentName: "Codex",
      changeId: "add-approval-relay",
    });
    const bundle = makeEvidenceBundle({
      taskId: taskItem.task.id,
      candidateSha: CANDIDATE_SHA_A,
    });

    assertCleanSurface(
      "EvidenceChecklist",
      renderWithClock(
        createElement(EvidenceChecklist, {
          bundle,
          confirmedIds: new Set<string>(),
          onToggleConfirm: () => undefined,
        }),
      ),
    );

    assertCleanSurface(
      "ReviewScreen",
      renderWithClock(
        createElement(ReviewScreen, {
          task: taskItem.task,
          repoLabel: "示例仓库",
          agentName: "Codex",
          bundle,
          onAccept: () => undefined,
        }),
      ),
    );

    assertCleanSurface(
      "VirtualizedDiff",
      renderWithClock(
        createElement(VirtualizedDiff, {
          lines: [{ index: 0, kind: "add", newLine: 1, text: "const x = 1;" }],
          files: [{ path: "apps/shell/src/App.tsx", added: 1, removed: 0 }],
        }),
      ),
    );

    assertCleanSurface(
      "SendBackPanel",
      renderWithClock(
        createElement(SendBackPanel, {
          taskId: taskItem.task.id,
          agentName: "Codex",
          onSendBack: () => undefined,
          onCancel: () => undefined,
        }),
      ),
    );

    assertCleanSurface(
      "DiscardDialog",
      renderWithClock(
        createElement(DiscardDialog, {
          open: true,
          taskId: taskItem.task.id,
          changeId: "add-approval-relay",
          branch: "change/add-approval-relay",
          unmergedCommitCount: 3,
          onConfirmDiscard: () => undefined,
          onCancel: () => undefined,
        }),
      ),
    );

    assertCleanSurface(
      "FinalizeView",
      renderWithClock(
        createElement(FinalizeView, {
          task: makeTaskBoardItem({ state: "finalizing" }).task,
          repoLabel: "示例仓库",
          acceptedAt: REVIEW_NOW_ISO,
          steps: [{ id: "s1", label: "推送分支", state: "step.running", startedAt: REVIEW_NOW_ISO }],
        }),
      ),
    );

    assertCleanSurface(
      "AwaitingMergeView",
      renderWithClock(
        createElement(AwaitingMergeView, {
          task: makeTaskBoardItem({ state: "awaiting_merge", reason: "ci_failed" }).task,
          repoLabel: "示例仓库",
          pr: {
            number: 42,
            title: "变更合并",
            url: "https://github.com/example/repo/pull/42",
            ciChecks: [{ id: "c1", name: "check", state: "step.failed" }],
            failingLogTail: "1 fail",
          },
          onOpenPr: () => undefined,
          onSendBack: () => undefined,
        }),
      ),
    );

    assertCleanSurface(
      "UnknownOutcomeView",
      renderWithClock(
        createElement(UnknownOutcomeView, {
          task: makeTaskBoardItem({ state: "outcome_unknown", reason: "archive_unconfirmed" }).task,
          repoLabel: "示例仓库",
          agentName: "Codex",
          evidence: {
            confirmedFacts: ["已派发第 1 次尝试"],
            unconfirmedItems: ["归档结果未确认"],
          },
          initialPanel: "mark",
          onResolve: () => undefined,
        }),
      ),
    );
  });

  test("settings pages (agents, templates, credentials) pass voice.md", () => {
    const agentsProps = {
      agents: [SAMPLE_AGENT],
      settings: SAMPLE_SETTINGS,
      initialOptInAgentId: SAMPLE_AGENT.id,
      onConfigure: () => undefined,
      onRecheck: () => undefined,
      onOptIn: () => undefined,
      onUpdateSettings: () => undefined,
    };
    const templatesProps = {
      repos: [SAMPLE_REPO],
      templates: [SAMPLE_TEMPLATE],
      agents: [SAMPLE_AGENT],
      credentials: [{ id: CRED_ID, label: "示例密钥" }],
      worktreeRoot: "/Users/owner/worktrees",
      initialPendingInjection: { credentialId: CRED_ID, envName: "NPM_TOKEN" },
      onSaveTemplate: () => undefined,
      onConfirmChecks: () => undefined,
    };
    const credentialsProps = {
      credentials: [SAMPLE_CRED],
      templateNames: { [TEMPLATE_ID]: "示例仓库" },
      initialEnterId: CRED_ID,
      initialRemoveId: CRED_ID,
      onSetCredential: () => undefined,
      onRemoveCredential: () => undefined,
    };

    assertCleanSurface("AgentsPage", renderWithClock(createElement(AgentsPage, agentsProps)));
    assertCleanSurface("RepoTemplatesPage", renderWithClock(createElement(RepoTemplatesPage, templatesProps)));
    assertCleanSurface("CredentialsPage", renderWithClock(createElement(CredentialsPage, credentialsProps)));
    assertCleanSurface(
      "CredentialsPage(denied)",
      renderWithClock(
        createElement(CredentialsPage, {
          ...credentialsProps,
          credentials: [{ ...SAMPLE_CRED, state: "keychain_denied" }],
          initialEnterId: null,
          initialRemoveId: null,
        }),
      ),
    );
    assertCleanSurface(
      "SettingsScreen",
      renderWithClock(
        createElement(SettingsScreen, {
          initialTab: "agents",
          agentsProps,
          templatesProps,
          credentialsProps,
        }),
      ),
    );
  });
});
