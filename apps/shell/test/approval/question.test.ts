import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { newId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  composeQuestionAnswer,
  QuestionCard,
  submitQuestionAnswer,
  submitQuestionResend,
  type QuestionCardProjection,
  type QuestionCommand,
  type QuestionProjectionRow,
} from "../../src/approval/index.ts";
import { labelOf, REASONS, specOf, StatusNowProvider } from "../../src/status/index.ts";
import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";

const originalTz = process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeAll(() => {
  process.env["TZ"] = "UTC";
});
afterAll(() => {
  process.env["TZ"] = originalTz;
});

const Q_NOW_ISO = "2026-12-10T14:32:00.000Z";
const Q_NOW_MS = Date.parse(Q_NOW_ISO);

let qSeq = 1;
function nextIds() {
  const n = qSeq;
  qSeq += 1;
  return { next: () => `01ARZ3NDEKTSV4RRFFQ75Q${String(n).padStart(4, "0")}` };
}

function makeQuestionProjection(overrides: Partial<QuestionProjectionRow> = {}): QuestionCardProjection {
  const question: QuestionProjectionRow = {
    entity: "question",
    id: newId("question", nextIds()),
    version: 1,
    asOf: Q_NOW_ISO,
    state: "pending",
    since: "2026-12-10T14:31:55.000Z",
    taskId: newId("task", nextIds()),
    attemptId: newId("attempt", nextIds()),
    generation: 1,
    source: "tt_ask",
    text: "核心重连后是否保留未完成的草稿？",
    options: [
      { id: "opt-1", label: "保留本地草稿" },
      { id: "opt-2", label: "以最新快照为准" },
    ],
    ...overrides,
  };
  return {
    question,
    attentionId: newId("attention", nextIds()),
    agentName: "Codex",
    agentMono: "Cx",
    laneLabel: "owner-socket",
    changeId: "core-transport",
    context: "该选择只影响当前任务的界面草稿处理。",
    answeredAt: "14:32",
  };
}

describe("QuestionCard (G-18): pending, sending, answered receipt, superseded, delivery_failed", () => {
  test("pending shows agent, lane, change id, verbatim question text, options, and free text", () => {
    const projection = makeQuestionProjection({ state: "pending" });
    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => Q_NOW_MS },
        createElement(QuestionCard, { projection, onCommand: () => undefined }),
      ),
    );
    expect(html).toContain("Codex › owner-socket");
    expect(html).toContain("core-transport");
    expect(html).toContain("核心重连后是否保留未完成的草稿？");
    expect(html).toContain("保留本地草稿");
    expect(html).toContain("以最新快照为准");
    expect(html).toContain('data-testid="question-free-text"');
    expect(html).toContain(labelOf("question.pending"));
    expect(composeQuestionAnswer("opt-1", "", projection.question.options)).toEqual({ optionId: "opt-1" });
    expect(composeQuestionAnswer("opt-1", "重连后提示", projection.question.options)).toEqual({
      text: "保留本地草稿。重连后提示",
    });
  });

  test("sending shows spinner and 15 s registry slow label without optimistic receipt; receipt appears only on question.answered", () => {
    const sending = makeQuestionProjection({
      state: "sending",
      since: "2026-12-10T14:31:40.000Z",
    });
    const slowLabel = specOf("question.sending").after?.label;
    expect(slowLabel).toBe("等待对方确认");

    const sendingHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => Q_NOW_MS },
        createElement(QuestionCard, { projection: sending, onCommand: () => undefined }),
      ),
    );
    expect(sendingHtml).toContain('aria-busy="true"');
    expect(sendingHtml).toContain(slowLabel ?? "");
    expect(sendingHtml).not.toContain('data-testid="question-receipt"');
    expect(sendingHtml).not.toContain(labelOf("question.answered"));

    const answered = makeQuestionProjection({
      state: "answered",
      answer: { optionId: "opt-2" },
      answeredBy: "owner",
    });
    const answeredHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => Q_NOW_MS },
        createElement(QuestionCard, { projection: answered, onCommand: () => undefined }),
      ),
    );
    expect(answeredHtml).toContain('data-testid="question-receipt"');
    expect(answeredHtml).toContain(labelOf("question.answered"));
    expect(answeredHtml).toContain("“以最新快照为准”");
  });

  test("delivery_failed shows alert and 重新发送; superseded renders inert receipt; CommandClient sends one command per press", () => {
    const issued: QuestionCommand[] = [];
    const failed = makeQuestionProjection({
      state: "delivery_failed",
      reason: "agent_disconnected",
    });
    const failedHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => Q_NOW_MS },
        createElement(QuestionCard, { projection: failed, onCommand: (c) => issued.push(c) }),
      ),
    );
    expect(failedHtml).toContain('role="alert"');
    expect(failedHtml).toContain(labelOf("question.delivery_failed"));
    expect(failedHtml).toContain(REASONS["question.delivery_failed.agent_disconnected"]);
    expect(failedHtml).toContain("重新发送");
    expect(issued).toEqual([]);

    const superseded = makeQuestionProjection({
      state: "superseded",
      reason: "task_ended",
    });
    const supersededHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => Q_NOW_MS },
        createElement(QuestionCard, { projection: superseded, onCommand: () => undefined }),
      ),
    );
    expect(supersededHtml).toContain('data-testid="question-superseded"');
    expect(supersededHtml).toContain('inert=""');
    expect(supersededHtml).toContain(labelOf("question.superseded"));
    expect(supersededHtml).toContain(REASONS["question.superseded.task_ended"]);
    expect(supersededHtml).not.toContain("发送回答");

    // CommandClient deduplicates double-press into one attention.answer and one question.resend.
    const sent: OutboundCommandFrame[] = [];
    let c = 1;
    const client = createCommandClient({
      sender: { sendCommand: (f) => sent.push(f) },
      ids: { next: () => `01ARZ3NDEKTSV4RRFFQ75C${String(c++).padStart(4, "0")}` },
      clock: { now: () => Q_NOW_ISO },
    });
    client.onConnected(1);

    const a1 = submitQuestionAnswer(client, failed.attentionId, { optionId: "opt-1" });
    const a2 = submitQuestionAnswer(client, failed.attentionId, { optionId: "opt-1" });
    expect(a1).toBe(a2);

    const r1 = submitQuestionResend(client, failed.question.id);
    const r2 = submitQuestionResend(client, failed.question.id);
    expect(r1).toBe(r2);

    expect(sent.map((f) => f.name)).toEqual(["attention.answer", "question.resend"]);
  });
});
