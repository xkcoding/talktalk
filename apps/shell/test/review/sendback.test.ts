import { describe, expect, test } from "bun:test";

import { newId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DiscardDialog, SendBackPanel, submitTaskDiscard, submitTaskSendBack } from "../../src/review/index.ts";
import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";
import { REVIEW_NOW_ISO } from "./fixtures.ts";

function makeClient() {
  const sent: OutboundCommandFrame[] = [];
  let seq = 0;
  const client = createCommandClient({
    sender: {
      sendCommand: (frame) => {
        sent.push(frame);
      },
    },
    clock: {
      now: () => REVIEW_NOW_ISO,
    },
    ids: {
      next: () => {
        seq += 1;
        return `01ARZ3NDEKTSV4RRFFQ69G5S${String(seq).padStart(2, "0")}`;
      },
    },
  });
  client.onConnected(1);
  return { client, sent };
}

describe("send back with note and discard confirmation dialog", () => {
  test("send back carries the exact note and issues one task.sendBack command", async () => {
    const taskId = newId("task", { next: () => "01ARZ3NDEKTSV4RRFFQ69G5FAV" });
    const { client, sent } = makeClient();

    const emptyHtml = renderToStaticMarkup(
      createElement(SendBackPanel, {
        taskId,
        agentName: "Codex",
        onSendBack: () => undefined,
        onCancel: () => undefined,
      }),
    );
    expect(emptyHtml).toContain("给 Codex 的修改说明");
    expect(emptyHtml).toContain("不占用自动修复轮次");
    expect(emptyHtml).toMatch(/aria-disabled="true"/);

    const filledHtml = renderToStaticMarkup(
      createElement(SendBackPanel, {
        taskId,
        agentName: "Codex",
        initialNote: "补上失败用例",
        onSendBack: () => undefined,
        onCancel: () => undefined,
      }),
    );
    expect(filledHtml).toContain("补上失败用例");
    expect(filledHtml).not.toMatch(/aria-disabled="true"/);

    const promise = submitTaskSendBack(client, { taskId, note: "补上失败用例" });
    expect(sent).toHaveLength(1);
    const frame = sent[0];
    expect(frame?.name).toBe("task.sendBack");
    expect(frame?.args).toEqual({ taskId, note: "补上失败用例" });

    const commandId = frame?.commandId ?? newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ69G5S01" });
    client.handleResult({
      type: "result",
      commandId,
      ok: true,
      receipt: { commandId, at: REVIEW_NOW_ISO, seq: 1, duplicate: false },
      value: {},
    });
    const outcome = await promise;
    expect(outcome.ok).toBe(true);
    expect(sent).toHaveLength(1);
  });

  test("discard dialog restates change id, branch, commit count; Cancel is default and leading; button is 放弃任务; dismiss sends nothing", async () => {
    const taskId = newId("task", { next: () => "01ARZ3NDEKTSV4RRFFQ69G5FAW" });
    const { client, sent } = makeClient();

    const closedHtml = renderToStaticMarkup(
      createElement(DiscardDialog, {
        open: false,
        taskId,
        changeId: "add-approval-relay",
        branch: "change/add-approval-relay",
        unmergedCommitCount: 3,
        onConfirmDiscard: () => undefined,
        onCancel: () => undefined,
      }),
    );
    expect(closedHtml).toBe("");
    expect(sent).toHaveLength(0);

    const openHtml = renderToStaticMarkup(
      createElement(DiscardDialog, {
        open: true,
        taskId,
        changeId: "add-approval-relay",
        branch: "change/add-approval-relay",
        unmergedCommitCount: 3,
        filesChanged: 9,
        addedLines: 221,
        removedLines: 44,
        onConfirmDiscard: () => undefined,
        onCancel: () => undefined,
      }),
    );

    expect(openHtml).toContain('role="alertdialog"');
    expect(openHtml).toContain("放弃 add-approval-relay？");
    expect(openHtml).toContain("change/add-approval-relay");
    expect(openHtml).toContain("3 个未合并提交");
    expect(openHtml).toContain("这一步不能撤销");

    // Cancel must be default and leading, before the destructive verb button 放弃任务.
    const cancelIdx = openHtml.indexOf(">取消<");
    const confirmIdx = openHtml.indexOf(">放弃任务<");
    expect(cancelIdx).toBeGreaterThan(-1);
    expect(confirmIdx).toBeGreaterThan(cancelIdx);
    expect(openHtml).toContain('data-default-action="true"');

    // Dismiss sends nothing.
    expect(sent).toHaveLength(0);

    // Confirming sends strictly one task.discard command.
    const discardPromise = submitTaskDiscard(client, { taskId });
    expect(sent).toHaveLength(1);
    const frame = sent[0];
    expect(frame?.name).toBe("task.discard");
    expect(frame?.args).toEqual({ taskId });

    const commandId = frame?.commandId ?? newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ69G5S01" });
    client.handleResult({
      type: "result",
      commandId,
      ok: true,
      receipt: { commandId, at: REVIEW_NOW_ISO, seq: 1, duplicate: false },
      value: {},
    });
    const outcome = await discardPromise;
    expect(outcome.ok).toBe(true);
  });
});
