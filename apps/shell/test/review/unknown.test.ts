import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { newId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { submitResolveUnknown, UnknownOutcomeView, type UnknownEvidenceAttachment } from "../../src/review/index.ts";
import { labelOf, REASONS, StatusNowProvider } from "../../src/status/index.ts";
import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";
import { makeTaskBoardItem } from "../lanes/fixtures.ts";
import { REVIEW_NOW_ISO, REVIEW_NOW_MS } from "./fixtures.ts";

const SAMPLE_EVIDENCE: UnknownEvidenceAttachment = {
  confirmedFacts: ["14:02 派发第 1 次尝试", "14:18 批准执行外部命令"],
  unconfirmedItems: ["最后一条操作是否已完成无法确认"],
  diffSummary: "4 个文件 · +88 −12",
  journalTail: ["14:20:31 host disconnect", "14:20:32 probe inconclusive"],
};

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
        return `01ARZ3NDEKTSV4RRFFQ69G5V${String(seq).padStart(2, "0")}`;
      },
    },
  });
  client.onConnected(1);
  return { client, sent };
}

describe("unknown-outcome item", () => {
  test("renders lane_host_lost, verify_unclear, and archive_unconfirmed with registry reason, evidence, and exactly three owner actions", () => {
    const reasons = [
      ["lane_host_lost", REASONS["task.outcome_unknown.lane_host_lost"]],
      ["verify_unclear", REASONS["task.outcome_unknown.verify_unclear"]],
      ["archive_unconfirmed", REASONS["task.outcome_unknown.archive_unconfirmed"]],
    ] as const;

    for (const [reason, expectedText] of reasons) {
      const item = makeTaskBoardItem({
        state: "outcome_unknown",
        reason,
        changeId: "keychain-ffi",
      });
      const html = renderToStaticMarkup(
        createElement(
          StatusNowProvider,
          { value: () => REVIEW_NOW_MS },
          createElement(UnknownOutcomeView, {
            task: item.task,
            repoLabel: "talktalk",
            agentName: "Codex",
            evidence: SAMPLE_EVIDENCE,
            onResolve: () => undefined,
          }),
        ),
      );

      expect(html).toContain(labelOf("task.outcome_unknown"));
      expect(html).toContain(expectedText);
      expect(html).toContain("4 个文件 · +88 −12");
      expect(html).toContain("14:20:31 host disconnect");

      // Exactly three owner actions in the bar.
      const barMatch = /data-slot="unknown-action-bar"[\s\S]*?<\/div><\/div>/.exec(html);
      expect(barMatch).not.toBeNull();
      const buttons = [...(barMatch?.[0] ?? "").matchAll(/<button\b/g)];
      expect(buttons).toHaveLength(3);
      expect(html).toContain("查看记录");
      expect(html).toContain("标记结果");
      expect(html).toContain("重新派发");

      if (reason === "archive_unconfirmed") {
        expect(html).toContain('data-slot="archive-kept-notice"');
        expect(html).toContain("工作区已保留");
        expect(html).not.toMatch(/<button[^>]*>[^<]*清理/);
      }
    }
  });

  test("mark-result dialog and redispatch dialog keep Cancel default/leading and send task.resolveUnknown only on confirmation", async () => {
    const item = makeTaskBoardItem({
      state: "outcome_unknown",
      reason: "lane_host_lost",
      changeId: "keychain-ffi",
    });
    const { client, sent } = makeClient();

    const markHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(UnknownOutcomeView, {
          task: item.task,
          repoLabel: "talktalk",
          agentName: "Codex",
          evidence: SAMPLE_EVIDENCE,
          initialPanel: "mark",
          onResolve: () => undefined,
        }),
      ),
    );
    expect(markHtml).toContain('data-slot="mark-result-dialog"');
    expect(markHtml).toContain("为 keychain-ffi 标记结果");
    const cancelIdx = markHtml.indexOf(">取消<");
    const doneIdx = markHtml.indexOf(`>${labelOf("task.done")}<`);
    const failedIdx = markHtml.indexOf(`>${labelOf("task.failed")}<`);
    expect(cancelIdx).toBeGreaterThan(-1);
    expect(doneIdx).toBeGreaterThan(cancelIdx);
    expect(failedIdx).toBeGreaterThan(doneIdx);
    expect(sent).toHaveLength(0);

    const redispatchHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(UnknownOutcomeView, {
          task: item.task,
          repoLabel: "talktalk",
          agentName: "Codex",
          evidence: SAMPLE_EVIDENCE,
          initialPanel: "redispatch",
          onResolve: () => undefined,
        }),
      ),
    );
    expect(redispatchHtml).toContain('data-slot="redispatch-dialog"');
    expect(redispatchHtml).toContain("重新派发 keychain-ffi？");
    expect(redispatchHtml).toContain('data-default-action="true"');

    // Confirming mark sends task.resolveUnknown with resolution and note.
    const markPromise = submitResolveUnknown(client, {
      taskId: item.task.id,
      resolution: "failed",
      note: "已核对目标仓库无提交",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe("task.resolveUnknown");
    expect(sent[0]?.args).toEqual({
      taskId: item.task.id,
      resolution: "failed",
      note: "已核对目标仓库无提交",
    });
    const cmd1 = sent[0]?.commandId ?? newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ69G5V01" });
    client.handleResult({
      type: "result",
      commandId: cmd1,
      ok: true,
      receipt: { commandId: cmd1, at: REVIEW_NOW_ISO, seq: 1, duplicate: false },
      value: {},
    });
    expect((await markPromise).ok).toBe(true);

    // Confirming re-dispatch sends task.resolveUnknown with resolution: "redispatch".
    const rePromise = submitResolveUnknown(client, {
      taskId: item.task.id,
      resolution: "redispatch",
    });
    expect(sent).toHaveLength(2);
    expect(sent[1]?.name).toBe("task.resolveUnknown");
    expect(sent[1]?.args).toEqual({ taskId: item.task.id, resolution: "redispatch" });
    const cmd2 = sent[1]?.commandId ?? newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ69G5V02" });
    client.handleResult({
      type: "result",
      commandId: cmd2,
      ok: true,
      receipt: { commandId: cmd2, at: REVIEW_NOW_ISO, seq: 2, duplicate: false },
      value: {},
    });
    expect((await rePromise).ok).toBe(true);
  });

  test("no task.retry command exists anywhere in UnknownOutcomeView", () => {
    const source = readFileSync(resolve(import.meta.dir, "../../src/review/UnknownOutcomeView.tsx"), "utf8");
    expect(source).not.toContain("task.retry");
  });
});
