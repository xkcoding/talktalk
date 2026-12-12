import { describe, test } from "bun:test";

import { newId } from "@talktalk/protocol";
import { createElement } from "react";

import { ApprovalCard, ApprovalQueue, QuestionCard } from "../../src/approval/index.ts";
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
import { AgentsPage, CredentialsPage, RepoTemplatesPage, SettingsScreen } from "../../src/settings/index.ts";
import { makeApprovalProjection } from "../approval/fixtures.ts";
import { makeTaskBoardItem } from "../lanes/fixtures.ts";
import {
  AGENT_ID,
  assertCleanSurface,
  CRED_ID,
  renderWithClock,
  REPO_ID,
  SAMPLE_AGENT,
  SAMPLE_CRED,
  SAMPLE_QUESTION,
  SAMPLE_REPO,
  SAMPLE_SETTINGS,
  SAMPLE_TEMPLATE,
  TEMPLATE_ID,
} from "./copy-surfaces-helpers.ts";
import { CANDIDATE_SHA_A, makeEvidenceBundle, REVIEW_NOW_ISO } from "./fixtures.ts";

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

    assertCleanSurface(
      "QuestionCard",
      renderWithClock(createElement(QuestionCard, { projection: SAMPLE_QUESTION, onCommand: () => undefined })),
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
