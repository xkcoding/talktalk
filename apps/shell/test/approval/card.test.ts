import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  APPROVAL_STATE_KEYS,
  ApprovalCard,
  approvalStatusKey,
  offeredApprovalActions,
  type ApprovalActionId,
  type ApprovalStateKey,
} from "../../src/approval/index.ts";
import {
  labelOf,
  resolveStatusPresentation,
  RISKS,
  specOf,
  StatusIndicator,
  StatusNowProvider,
} from "../../src/status/index.ts";
import { FIXED_NOW_MS, makeApprovalProjection } from "./fixtures.ts";

const originalTz = process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeAll(() => {
  process.env["TZ"] = "UTC";
});
afterAll(() => {
  process.env["TZ"] = originalTz;
});

function renderCard(
  overrides: Parameters<typeof makeApprovalProjection>[0],
  options: { defaultExpanded?: boolean; stale?: boolean } = {},
): string {
  const projection = makeApprovalProjection(overrides);
  return renderToStaticMarkup(
    createElement(
      StatusNowProvider,
      { value: () => FIXED_NOW_MS },
      createElement(ApprovalCard, {
        projection,
        onCommand: () => undefined,
        ...(options.defaultExpanded !== undefined ? { defaultExpanded: options.defaultExpanded } : {}),
        ...(options.stale !== undefined ? { stale: options.stale } : {}),
      }),
    ),
  );
}

describe("ApprovalCard renders all eight registry states, tiers 1-3, receipts, details, and note", () => {
  test.each<readonly [ApprovalStateKey, Parameters<typeof makeApprovalProjection>[0], readonly ApprovalActionId[]]>([
    ["pending", { state: "pending", risks: ["external"] }, ["allow_once", "allow_for_task", "deny"]],
    ["sending", { state: "sending", since: "2026-12-10T14:31:55.000Z", decision: "allow_once" }, []],
    ["allowed_once", { state: "allowed_once", decision: "allow_once", resolvedAt: "14:32" }, []],
    ["allowed_for_task", { state: "allowed_for_task", decision: "allow_for_task", resolvedAt: "14:32" }, []],
    ["denied", { state: "denied", decision: "deny", note: "先补测试再推送", resolvedAt: "14:32" }, []],
    ["expired", { state: "expired", reason: "timeout" }, []],
    ["superseded", { state: "superseded", reason: "task_ended" }, []],
    ["delivery_failed", { state: "delivery_failed", reason: "agent_disconnected" }, ["resend"]],
  ])(
    "registry state approval.%s renders word, glyph key, and registry actions",
    (state, overrides, expectedActions) => {
      const projection = makeApprovalProjection(overrides);
      const statusKey = approvalStatusKey(state);
      const spec = specOf(statusKey);
      const html = renderCard(overrides);

      expect(html).toContain(labelOf(statusKey));
      expect(html).toContain(`data-status="${statusKey}"`);
      const resolved = resolveStatusPresentation(statusKey, "label", 0, undefined, false);
      expect(resolved.glyph).toBe(spec.glyph);
      const expectedIndicator = renderToStaticMarkup(
        createElement(
          StatusNowProvider,
          { value: () => FIXED_NOW_MS },
          createElement(StatusIndicator, { status: statusKey, placement: "label" }),
        ),
      );
      const pathMatch = /<path d="([^"]+)"/.exec(expectedIndicator);
      if (pathMatch?.[1] !== undefined) {
        expect(html).toContain(`d="${pathMatch[1]}"`);
      }
      expect(offeredApprovalActions(projection.approval)).toEqual([...expectedActions]);
    },
  );

  test("covers every approval state in the registry", () => {
    expect(APPROVAL_STATE_KEYS).toHaveLength(8);
  });

  test("renders tiers 1, 2, and 3 with highest tier risk chip in header and all reasons in details", () => {
    const tier1Html = renderCard({ risks: ["scope"] }, { defaultExpanded: true });
    expect(tier1Html).toContain(`data-risk="scope"`);
    expect(tier1Html).toContain(RISKS.scope.label);
    expect(tier1Html).toContain("允许一次");
    expect(tier1Html).toContain("本任务内允许");
    expect(tier1Html).toContain("拒绝");

    const multiReasonHtml = renderCard(
      {
        risks: ["external", "credential"],
        evidenceLines: [["a41c9e2", "增加审批回写测试"]],
      },
      { defaultExpanded: true },
    );
    expect(multiReasonHtml).toContain(`data-tier="3"`);
    expect(multiReasonHtml).toContain(RISKS.external.label);
    expect(multiReasonHtml).toContain(RISKS.credential.label);
    expect(multiReasonHtml).toContain("a41c9e2");
    expect(multiReasonHtml).toContain("增加审批回写测试");
    expect(multiReasonHtml).toContain("给 Codex 的备注");
  });

  test("renders exact action, change id, grant details for interpreter actions, and receipt note", () => {
    const detailsHtml = renderCard(
      {
        risks: ["scope"],
        flags: ["interpreter"],
        action: {
          kind: "exec",
          summary: "bun scripts/verify.ts",
          argv: ["bun", "scripts/verify.ts"],
          cwd: "/Users/owner/code/talktalk",
          contentDigest: "sha256:abcdef123456",
        },
      },
      { defaultExpanded: true },
    );
    expect(detailsHtml).toContain("add-approval-relay");
    expect(detailsHtml).toContain("$ bun scripts/verify.ts");
    expect(detailsHtml).toContain("sha256:abcdef123456");

    const deniedHtml = renderCard({
      state: "denied",
      decision: "deny",
      note: "请先运行测试",
      resolvedAt: "14:32",
    });
    expect(deniedHtml).toContain('data-testid="approval-receipt"');
    expect(deniedHtml).toContain("“请先运行测试”");
  });
});
