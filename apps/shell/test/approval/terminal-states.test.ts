import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  ApprovalCard,
  initialApprovalDraft,
  reconcileApprovalDraft,
  resolveApprovalOwnerAction,
  type ApprovalCommand,
} from "../../src/approval/index.ts";
import { labelOf, REASONS, StatusNowProvider } from "../../src/status/index.ts";
import { FIXED_NOW_MS, makeApprovalProjection } from "./fixtures.ts";

const originalTz = process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeAll(() => {
  process.env["TZ"] = "UTC";
});
afterAll(() => {
  process.env["TZ"] = originalTz;
});

describe("ApprovalCard terminal, delivery-failed, and stale states", () => {
  test("delivery_failed shows alert with registry reason and retries only on owner action", () => {
    const issued: ApprovalCommand[] = [];
    const projection = makeApprovalProjection({
      state: "delivery_failed",
      reason: "agent_disconnected",
    });

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => FIXED_NOW_MS },
        createElement(ApprovalCard, {
          projection,
          onCommand: (cmd) => issued.push(cmd),
        }),
      ),
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain(labelOf("approval.delivery_failed"));
    expect(html).toContain(REASONS["approval.delivery_failed.agent_disconnected"]);
    expect(html).toContain('data-testid="approval-retry"');
    expect(html).toContain("重试");
    // Rendering delivery_failed must never trigger an automatic resend.
    expect(issued).toEqual([]);

    // Owner explicitly presses 重试 -> issues exactly one approval.resend command.
    const resendCmd = resolveApprovalOwnerAction(projection, "resend");
    expect(resendCmd).toEqual({ kind: "resend", approvalId: projection.approval.id });
    // Regular answer decisions are refused on delivery_failed.
    expect(resolveApprovalOwnerAction(projection, "allow_once")).toBeNull();
  });

  test("superseded drops any typed note, stays inert, and sends nothing", () => {
    const draft = { ...initialApprovalDraft("pending", true), note: "还在写拒绝理由" };
    const afterSuperseded = reconcileApprovalDraft(draft, "superseded");
    expect(afterSuperseded.note).toBe("");
    expect(afterSuperseded.expanded).toBe(false);

    const projection = makeApprovalProjection({
      state: "superseded",
      reason: "cleared",
    });
    expect(resolveApprovalOwnerAction(projection, "deny", { note: "还在写拒绝理由" })).toBeNull();
    expect(resolveApprovalOwnerAction(projection, "resend")).toBeNull();

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => FIXED_NOW_MS },
        createElement(ApprovalCard, {
          projection,
          defaultExpanded: true,
          onCommand: () => undefined,
        }),
      ),
    );
    expect(html).toContain('data-testid="approval-superseded"');
    expect(html).toContain('inert=""');
    expect(html).toContain(labelOf("approval.superseded"));
    expect(html).toContain(REASONS["approval.superseded.cleared"]);
    expect(html).not.toContain('data-testid="approval-note-input"');
  });

  test("expired stays in place, is inert, shows registry reason and time, and cannot be re-asked", () => {
    const projection = makeApprovalProjection({
      state: "expired",
      reason: "timeout",
      since: "2026-12-10T14:32:00.000Z",
    });
    expect(resolveApprovalOwnerAction(projection, "allow_once")).toBeNull();
    expect(resolveApprovalOwnerAction(projection, "resend")).toBeNull();

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => FIXED_NOW_MS },
        createElement(ApprovalCard, {
          projection,
          onCommand: () => undefined,
        }),
      ),
    );
    expect(html).toContain('data-expired="true"');
    expect(html).toContain('inert=""');
    expect(html).toContain(labelOf("approval.expired"));
    expect(html).toContain(REASONS["approval.expired.timeout"]);
    expect(html).toContain("14:32");
    expect(html).not.toContain('data-testid="approval-allow-once"');
    expect(html).not.toContain('data-testid="approval-retry"');
  });

  test("stale (core not connected) makes actions aria-disabled, focusable with reason, and sends nothing", () => {
    const projection = makeApprovalProjection({
      state: "pending",
      risks: ["external"],
    });
    expect(resolveApprovalOwnerAction(projection, "allow_once", { stale: true })).toBeNull();
    expect(resolveApprovalOwnerAction(projection, "allow_for_task", { stale: true })).toBeNull();
    expect(resolveApprovalOwnerAction(projection, "deny", { stale: true })).toBeNull();

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => FIXED_NOW_MS },
        createElement(ApprovalCard, {
          projection,
          stale: true,
          onCommand: () => undefined,
        }),
      ),
    );
    const reason = labelOf("core.disconnected");
    for (const testId of ["approval-allow-once", "approval-allow-for-task", "approval-deny"]) {
      expect(html).toContain(`data-testid="${testId}"`);
      expect(html).toMatch(new RegExp(`data-testid="${testId}"[^>]*aria-disabled="true"`));
      expect(html).toMatch(new RegExp(`data-testid="${testId}"[^>]*aria-label="[^"]*${reason}`));
      expect(html).toMatch(new RegExp(`data-testid="${testId}"[^>]*tabindex="0"`));
    }
  });
});
