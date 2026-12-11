import { describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  allowedTerminalTaskActions,
  LanesBoard,
  submitTaskRetry,
  TerminalTaskCard,
  type TaskProjectionRow,
  type TerminalTaskAction,
} from "../../src/lanes/index.ts";
import { labelOf, REASONS, StatusNowProvider, type ReasonCode } from "../../src/status/index.ts";
import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";
import { LANES_NOW_MS, makeTaskBoardItem } from "./fixtures.ts";

describe("Failed, blocked, and cancelled task presentation and retry", () => {
  test.each<
    readonly [TaskProjectionRow["state"], TaskProjectionRow["reason"], ReasonCode | null, readonly TerminalTaskAction[]]
  >([
    ["failed", "tests", "task.failed.tests", ["retry"]],
    ["failed", "agent_exit", "task.failed.agent_exit", ["retry"]],
    ["failed", "agent_start", "task.failed.agent_start", ["retry"]],
    ["failed", "pr_closed", "task.failed.pr_closed", ["retry", "discard"]],
    ["blocked", "dependency", "task.blocked.dependency", []],
    ["blocked", "owner_input", "task.blocked.owner_input", ["answer_question"]],
    ["cancelled", undefined, null, []],
  ])("state %s (reason %s) renders registry copy and only allowed actions", (state, reason, reasonCode, expected) => {
    const item = makeTaskBoardItem({ state, ...(reason !== undefined ? { reason } : {}) });
    expect(allowedTerminalTaskActions(item.task)).toEqual([...expected]);

    const cardHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => LANES_NOW_MS },
        createElement(TerminalTaskCard, {
          task: item.task,
          questionSlot: createElement("div", { "data-testid": "stub-question-card" }, "待回答的问题"),
          onRetry: () => undefined,
          onDiscard: () => undefined,
        }),
      ),
    );

    expect(cardHtml).toContain(labelOf(`task.${state}`));
    if (reasonCode !== null) {
      expect(cardHtml).toContain(REASONS[reasonCode]);
    }
    expect(cardHtml.includes('data-testid="terminal-retry-btn"')).toBe(expected.includes("retry"));
    expect(cardHtml.includes('data-testid="terminal-discard-btn"')).toBe(expected.includes("discard"));
    expect(cardHtml.includes('data-testid="stub-question-card"')).toBe(expected.includes("answer_question"));

    const boardHtml = renderToStaticMarkup(
      createElement(StatusNowProvider, { value: () => LANES_NOW_MS }, createElement(LanesBoard, { items: [item] })),
    );
    expect(boardHtml).toContain(labelOf(`task.${state}`));
    if (reasonCode !== null) {
      expect(boardHtml).toContain(REASONS[reasonCode]);
    }
  });

  test("retry sends exactly one task.retry command via CommandClient", () => {
    const sent: OutboundCommandFrame[] = [];
    let n = 1;
    const client = createCommandClient({
      sender: { sendCommand: (frame) => sent.push(frame) },
      ids: { next: () => `01ARZ3NDEKTSV4RRFFQ74T${String(n++).padStart(4, "0")}` },
      clock: { now: () => "2026-12-10T14:32:00.000Z" },
    });
    client.onConnected(1);

    const item = makeTaskBoardItem({ state: "failed", reason: "tests" });
    const p1 = submitTaskRetry(client, item.task.id);
    const p2 = submitTaskRetry(client, item.task.id);
    expect(p1).toBe(p2);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe("task.retry");
    expect(sent[0]?.args).toEqual({ taskId: item.task.id });
  });
});
