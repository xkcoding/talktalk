import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ApprovalCard, type ApprovalCommand } from "../../src/approval/index.ts";
import { labelOf, specOf, StatusNowProvider } from "../../src/status/index.ts";
import { makeApprovalProjection } from "./fixtures.ts";

const originalTz = process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeAll(() => {
  process.env["TZ"] = "UTC";
});
afterAll(() => {
  process.env["TZ"] = originalTz;
});

const SEND_SINCE_ISO = "2026-12-10T14:30:00.000Z";
const SEND_SINCE_MS = Date.parse(SEND_SINCE_ISO);

describe("INV-SURFACE-001 approval sending, acknowledgement, and no optimistic receipts", () => {
  test("INV-SURFACE-001: busy control and aria-busy stay visible without optimistic receipt until projection acknowledges", () => {
    const issued: ApprovalCommand[] = [];
    const base = makeApprovalProjection({
      state: "pending",
      since: SEND_SINCE_ISO,
      risks: ["external"],
    });

    // While command is in flight before core emits a receipt, no outcome receipt may render.
    const busyPendingHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => SEND_SINCE_MS + 500 },
        createElement(ApprovalCard, {
          projection: base,
          busy: true,
          pendingDecision: "deny",
          onCommand: (cmd) => issued.push(cmd),
        }),
      ),
    );
    expect(busyPendingHtml).toContain('aria-busy="true"');
    expect(busyPendingHtml).not.toContain('data-testid="approval-receipt"');
    expect(busyPendingHtml).not.toContain(labelOf("approval.denied"));
    expect(busyPendingHtml).toMatch(/data-testid="approval-allow-once"[^>]*disabled=""/);
    expect(busyPendingHtml).toMatch(/data-testid="approval-allow-for-task"[^>]*disabled=""/);
    expect(busyPendingHtml).toMatch(
      /data-busy="true" data-testid="approval-deny"[^>]*data-pending="true"[^>]*>.*approval\.sending.*拒绝/,
    );

    // Projection enters approval.sending: still no receipt, still busy.
    const sendingProjection = makeApprovalProjection({
      id: base.approval.id,
      attentionId: base.attentionId,
      state: "sending",
      since: SEND_SINCE_ISO,
      decision: "deny",
    });
    const sendingHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => SEND_SINCE_MS + 2_000 },
        createElement(ApprovalCard, {
          projection: sendingProjection,
          pendingDecision: "deny",
          onCommand: (cmd) => issued.push(cmd),
        }),
      ),
    );
    expect(sendingHtml).toContain('aria-busy="true"');
    expect(sendingHtml).toContain(labelOf("approval.sending"));
    expect(sendingHtml).not.toContain('data-testid="approval-receipt"');
    expect(sendingHtml).not.toContain(labelOf("approval.denied"));

    // Only after the core projection reports denied does the card collapse into a receipt.
    const deniedProjection = makeApprovalProjection({
      id: base.approval.id,
      attentionId: base.attentionId,
      state: "denied",
      since: SEND_SINCE_ISO,
      decision: "deny",
      note: "先补上失败测试",
      resolvedAt: "14:30",
    });
    const deniedHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => SEND_SINCE_MS + 3_000 },
        createElement(ApprovalCard, {
          projection: deniedProjection,
          onCommand: (cmd) => issued.push(cmd),
        }),
      ),
    );
    expect(deniedHtml).toContain('data-testid="approval-receipt"');
    expect(deniedHtml).toContain(labelOf("approval.denied"));
    expect(deniedHtml).toContain("“先补上失败测试”");
    expect(issued).toEqual([]);
  });

  test("INV-SURFACE-001: sending switches to the 15 s registry slow label with injected clock and never auto-retries", () => {
    const commands: ApprovalCommand[] = [];
    const sending = makeApprovalProjection({
      state: "sending",
      since: SEND_SINCE_ISO,
      decision: "allow_once",
    });
    const slowLabel = specOf("approval.sending").after?.label;
    expect(slowLabel).toBe("等待对方确认");

    const at14999 = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => SEND_SINCE_MS + 14_999 },
        createElement(ApprovalCard, {
          projection: sending,
          pendingDecision: "allow_once",
          onCommand: (cmd) => commands.push(cmd),
        }),
      ),
    );
    expect(at14999).toContain(labelOf("approval.sending"));
    expect(at14999).not.toContain("等待对方确认");

    const at15000 = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => SEND_SINCE_MS + 15_000 },
        createElement(ApprovalCard, {
          projection: sending,
          pendingDecision: "allow_once",
          onCommand: (cmd) => commands.push(cmd),
        }),
      ),
    );
    expect(at15000).toContain(slowLabel ?? "");
    expect(at15000).not.toContain('data-testid="approval-receipt"');
    // Still sending at 65 s: the shell never times out or retries locally.
    const at65000 = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => SEND_SINCE_MS + 65_000 },
        createElement(ApprovalCard, {
          projection: sending,
          pendingDecision: "allow_once",
          onCommand: (cmd) => commands.push(cmd),
        }),
      ),
    );
    expect(at65000).toContain(slowLabel ?? "");
    expect(at65000).not.toContain('data-testid="approval-receipt"');
    expect(commands).toEqual([]);
  });
});
