import { describe, expect, test } from "bun:test";

import { errorFrom, newId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  applyAcceptOutcome,
  buildTaskAcceptArgs,
  evaluateAcceptGating,
  initialAcceptState,
  reconcileAcceptState,
  ReviewScreen,
  submitTaskAccept,
  tamperFlagConfirmationId,
} from "../../src/review/index.ts";
import { StatusNowProvider } from "../../src/status/index.ts";
import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";
import { formatCommandError } from "../../src/transport/errors.ts";
import { makeTaskBoardItem } from "../lanes/fixtures.ts";
import { CANDIDATE_SHA_A, CANDIDATE_SHA_B, makeEvidenceBundle, REVIEW_NOW_ISO, REVIEW_NOW_MS } from "./fixtures.ts";

describe("INV-SURFACE-003 accept gating, candidate binding, and candidate change", () => {
  test("INV-SURFACE-003: 验收 stays inactive-but-focusable with count reason until every checklist and tamper item is confirmed", () => {
    const item = makeTaskBoardItem({ state: "awaiting_review", changeId: "add-approval-relay" });
    const bundle = makeEvidenceBundle({
      taskId: item.task.id,
      candidateSha: CANDIDATE_SHA_A,
      flags: [{ kind: "tests_removed", detail: "删除了旧测试文件" }],
    });

    // 1 tamper flag + 2 checklist items = 3 unchecked items.
    const gated = evaluateAcceptGating({
      taskState: "awaiting_review",
      bundle,
      confirmedIds: new Set(["item-manual-1"]),
      stale: false,
      staleReason: "核心未运行",
    });
    expect(gated.canAccept).toBe(false);
    expect(gated.remainingCount).toBe(2);
    expect(gated.reason).toBe("还有 2 项需要你确认");
    expect(buildTaskAcceptArgs(item.task.id, bundle, new Set(["item-manual-1"]))).toBeNull();

    const inactiveHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(ReviewScreen, {
          task: item.task,
          repoLabel: "talktalk",
          agentName: "Codex",
          bundle,
          initialConfirmedIds: ["item-manual-1"],
          onAccept: () => undefined,
        }),
      ),
    );
    expect(inactiveHtml).toContain("还有 2 项需要你确认");
    expect(inactiveHtml).toMatch(/data-testid="review-accept-btn"[^>]*aria-disabled="true"/);
    expect(inactiveHtml).toMatch(/data-testid="review-accept-btn"[^>]*tabindex="0"/);

    // Confirming all 3 items enables 验收 and binds candidateSha + confirmedItemIds.
    const allIds = [tamperFlagConfirmationId(0, "tests_removed"), "item-manual-1", "item-review-1"];
    const args = buildTaskAcceptArgs(item.task.id, bundle, new Set(allIds));
    expect(args).toEqual({
      taskId: item.task.id,
      candidateSha: CANDIDATE_SHA_A,
      confirmedItemIds: allIds,
    });

    const activeHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(ReviewScreen, {
          task: item.task,
          repoLabel: "talktalk",
          agentName: "Codex",
          bundle,
          initialConfirmedIds: allIds,
          onAccept: () => undefined,
        }),
      ),
    );
    expect(activeHtml).not.toMatch(/data-testid="review-accept-btn"[^>]*aria-disabled="true"/);

    // Wire command carries exact candidateSha and confirmedItemIds.
    const sent: OutboundCommandFrame[] = [];
    const client = createCommandClient({
      sender: { sendCommand: (f) => sent.push(f) },
      ids: { next: () => "01ARZ3NDEKTSV4RRFFQ81A0001" },
      clock: { now: () => REVIEW_NOW_ISO },
    });
    client.onConnected(1);
    if (args !== null) void submitTaskAccept(client, args);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe("task.accept");
    expect(sent[0]?.args).toEqual(args);
  });

  test("INV-SURFACE-003: candidate change or verifying drops confirmations, and stale_candidate shows factual new state", () => {
    const initial = initialAcceptState(CANDIDATE_SHA_A, ["item-manual-1", "item-review-1"]);
    expect(initial.confirmedIds.size).toBe(2);

    // Moving to verifying drops checkmarks immediately.
    const verifyingState = reconcileAcceptState(initial, CANDIDATE_SHA_A, "verifying");
    expect(verifyingState.confirmedIds.size).toBe(0);
    expect(verifyingState.notice).toContain("重新验证");

    // Moving to a new candidateSha drops checkmarks immediately.
    const newCandidateState = reconcileAcceptState(initial, CANDIDATE_SHA_B, "awaiting_review");
    expect(newCandidateState.candidateSha).toBe(CANDIDATE_SHA_B);
    expect(newCandidateState.confirmedIds.size).toBe(0);
    expect(newCandidateState.notice).toContain("候选版本已更新");

    // Stale accept reply precondition_failed (stale_candidate) shows the new state without apology.
    const err = errorFrom("precondition_failed", "candidate changed", {
      details: { reason: "stale_candidate" },
    });
    const afterStale = applyAcceptOutcome(initial, {
      ok: false,
      commandId: newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ81A0002" }),
      error: err,
      display: formatCommandError(err),
    });
    expect(afterStale.confirmedIds.size).toBe(0);
    expect(afterStale.notice).toContain("候选提交已变化");
    expect(afterStale.notice).not.toMatch(/抱歉|对不起|sorry/iu);
  });
});
