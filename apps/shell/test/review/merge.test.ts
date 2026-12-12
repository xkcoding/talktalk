import { describe, expect, test } from "bun:test";

import { newId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  AwaitingMergeView,
  FinalizeView,
  submitTaskOpenPr,
  submitTaskSendBack,
  type FinalizeStepItem,
  type PullRequestSummary,
} from "../../src/review/index.ts";
import { labelOf, REASONS, StatusNowProvider } from "../../src/status/index.ts";
import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";
import { makeTaskBoardItem } from "../lanes/fixtures.ts";
import { REVIEW_NOW_ISO, REVIEW_NOW_MS } from "./fixtures.ts";

function makeClient() {
  const sent: OutboundCommandFrame[] = [];
  let seq = 0;
  const client = createCommandClient({
    sender: {
      sendCommand: (frame) => {
        sent.push(frame);
      },
    },
    clock: { now: () => REVIEW_NOW_ISO },
    ids: {
      next: () => {
        seq += 1;
        return `01ARZ3NDEKTSV4RRFFQ69G5M${String(seq).padStart(2, "0")}`;
      },
    },
  });
  client.onConnected(1);
  return { client, sent };
}

const SAMPLE_PR: PullRequestSummary = {
  number: 42,
  title: "add-approval-relay",
  url: "https://github.com/xkcoding/talktalk/pull/42",
  ciChecks: [
    { id: "ci-1", name: "check:fast", state: "step.done", detail: "41 秒" },
    { id: "ci-2", name: "shell:playwright", state: "step.done", detail: "1 分 12 秒" },
  ],
};

describe("finalizing and merge-waiting views", () => {
  test("finalizing shows archive/push/PR steps and blocked(merge_conflict) shows reason and lane actions", () => {
    const finalizingItem = makeTaskBoardItem({
      state: "finalizing",
      changeId: "add-approval-relay",
    });
    const steps: readonly FinalizeStepItem[] = [
      { id: "archive", label: "归档 OpenSpec 变更并提交", state: "step.done" },
      { id: "push", label: "推送分支", state: "step.running", startedAt: REVIEW_NOW_ISO },
      { id: "pr", label: "创建拉取请求", state: "pending" },
    ];

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(FinalizeView, {
          task: finalizingItem.task,
          repoLabel: "talktalk",
          acceptedAt: REVIEW_NOW_ISO,
          steps,
        }),
      ),
    );
    expect(html).toContain(labelOf("task.finalizing"));
    expect(html).toContain("归档 OpenSpec 变更并提交");
    expect(html).toContain("推送分支");
    expect(html).toContain("创建拉取请求");
    expect(html).not.toContain('data-slot="merge-conflict-actions"');

    const conflictItem = makeTaskBoardItem({
      state: "blocked",
      reason: "merge_conflict",
      changeId: "add-approval-relay",
    });
    const conflictHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(FinalizeView, {
          task: conflictItem.task,
          repoLabel: "talktalk",
          steps: [
            { id: "archive", label: "归档 OpenSpec 变更并提交", state: "step.done" },
            { id: "push", label: "推送分支", state: "step.failed", detail: "目标分支冲突" },
            { id: "pr", label: "创建拉取请求", state: "pending" },
          ],
          onOpenLane: () => undefined,
          onSendBack: () => undefined,
        }),
      ),
    );
    expect(conflictHtml).toContain(labelOf("task.blocked"));
    expect(conflictHtml).toContain(REASONS["task.blocked.merge_conflict"]);
    expect(conflictHtml).toContain("打开工作区");
    expect(conflictHtml).toContain("退回修改");
  });

  test("awaiting_merge shows PR number, CI state, 打开 PR, and zero merge/close/approve controls", async () => {
    const item = makeTaskBoardItem({
      state: "awaiting_merge",
      changeId: "add-approval-relay",
    });
    const { client, sent } = makeClient();

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(AwaitingMergeView, {
          task: item.task,
          repoLabel: "talktalk",
          pr: SAMPLE_PR,
          onOpenPr: () => undefined,
        }),
      ),
    );
    expect(html).toContain("#42 add-approval-relay");
    expect(html).toContain(labelOf("task.awaiting_merge"));
    expect(html).toContain("check:fast");
    expect(html).toContain("打开 PR");
    expect(html).not.toMatch(/<button[^>]*>[^<]*(合并|合入|关闭 PR|批准 PR)/);

    const openPromise = submitTaskOpenPr(client, { taskId: item.task.id });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe("task.openPr");
    expect(sent[0]?.args).toEqual({ taskId: item.task.id });

    const commandId = sent[0]?.commandId ?? newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ69G5M01" });
    client.handleResult({
      type: "result",
      commandId,
      ok: true,
      receipt: { commandId, at: REVIEW_NOW_ISO, seq: 1, duplicate: false },
      value: {},
    });
    const outcome = await openPromise;
    expect(outcome.ok).toBe(true);
  });

  test("ci_failed shows reason, failing log tail, and 退回修复 sending task.sendBack", async () => {
    const item = makeTaskBoardItem({
      state: "awaiting_merge",
      reason: "ci_failed",
      changeId: "add-approval-relay",
    });
    const { client, sent } = makeClient();
    const ciFailedPr: PullRequestSummary = {
      ...SAMPLE_PR,
      ciChecks: [{ id: "ci-1", name: "check:fast", state: "step.failed", detail: "1 fail" }],
      failingLogTail: "FAIL apps/shell/test/review/accept.test.ts",
    };

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(AwaitingMergeView, {
          task: item.task,
          repoLabel: "talktalk",
          pr: ciFailedPr,
          onOpenPr: () => undefined,
          onSendBack: () => undefined,
        }),
      ),
    );
    expect(html).toContain(REASONS["task.awaiting_merge.ci_failed"]);
    expect(html).toContain("FAIL apps/shell/test/review/accept.test.ts");
    expect(html).toContain("退回修复");
    expect(html).toContain("打开 PR");

    const promise = submitTaskSendBack(client, {
      taskId: item.task.id,
      note: "PR 上的持续集成检查未通过，请结合日志修复后重新验证。",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe("task.sendBack");
    const commandId = sent[0]?.commandId ?? newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ69G5M01" });
    client.handleResult({
      type: "result",
      commandId,
      ok: true,
      receipt: { commandId, at: REVIEW_NOW_ISO, seq: 1, duplicate: false },
      value: {},
    });
    expect((await promise).ok).toBe(true);
  });

  test("done shows 已完成 with zero cleanup actions; pr_closed shows reason with 重试 and 放弃", () => {
    const doneItem = makeTaskBoardItem({ state: "done", changeId: "add-approval-relay" });
    const doneHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(AwaitingMergeView, {
          task: doneItem.task,
          repoLabel: "talktalk",
          pr: SAMPLE_PR,
          onOpenPr: () => undefined,
        }),
      ),
    );
    expect(doneHtml).toContain(labelOf("task.done"));
    expect(doneHtml).not.toContain("<button");
    expect(doneHtml).not.toContain("清理");

    const closedItem = makeTaskBoardItem({
      state: "failed",
      reason: "pr_closed",
      changeId: "add-approval-relay",
    });
    const closedHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(AwaitingMergeView, {
          task: closedItem.task,
          repoLabel: "talktalk",
          pr: SAMPLE_PR,
          onOpenPr: () => undefined,
          onRetry: () => undefined,
          onRequestDiscard: () => undefined,
        }),
      ),
    );
    expect(closedHtml).toContain(REASONS["task.failed.pr_closed"]);
    expect(closedHtml).toContain("重试");
    expect(closedHtml).toContain("放弃");
  });
});
