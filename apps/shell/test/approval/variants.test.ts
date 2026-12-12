import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  allowsTaskScope,
  ApprovalCard,
  formatApprovalActionPreview,
  offeredApprovalActions,
} from "../../src/approval/index.ts";
import { StatusNowProvider } from "../../src/status/index.ts";
import { FIXED_NOW_MS, makeApprovalProjection } from "./fixtures.ts";

const originalTz = process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeAll(() => {
  process.env["TZ"] = "UTC";
});
afterAll(() => {
  process.env["TZ"] = originalTz;
});

describe("ApprovalCard network and permission-widening variants", () => {
  test("network request shows destination and per-destination grant note", () => {
    const projection = makeApprovalProjection({
      risks: ["external"],
      action: {
        kind: "network",
        summary: "POST https://api.github.com:443/repos/xkcoding/talktalk/issues",
        host: "api.github.com",
        protocol: "https",
        port: 443,
      },
      impactLine: "向 GitHub API 发起网络请求",
    });

    expect(formatApprovalActionPreview(projection.approval.action)).toBe("https://api.github.com:443");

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

    expect(html).toContain("https://api.github.com:443");
    expect(html).toContain('data-testid="approval-network-note"');
    expect(html).toContain("本次授权仅覆盖目标 https://api.github.com:443，不放行其他地址。");
    expect(html).toContain('data-testid="approval-allow-for-task"');
  });

  test("permission-widening variant hides allow-for-task and lists all requested items", () => {
    const projection = makeApprovalProjection({
      risks: ["scope"],
      offers: ["allow_once", "allow_for_task", "deny"],
      action: {
        kind: "sandbox_widen",
        summary: "扩大沙箱读写范围",
      },
      requestedItems: ["/Users/owner/code/shared-fixtures (只读)", "registry.npmjs.org:443 (网络)"],
      impactLine: "编码代理请求放宽当前任务的工作区限制",
    });

    expect(allowsTaskScope(projection.approval)).toBe(false);
    expect(offeredApprovalActions(projection.approval)).toEqual(["allow_once", "deny"]);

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

    expect(html).not.toContain("本任务内允许");
    expect(html).not.toContain('data-testid="approval-allow-for-task"');
    expect(html).toContain('data-testid="approval-widening-items"');
    expect(html).toContain("/Users/owner/code/shared-fixtures (只读)");
    expect(html).toContain("registry.npmjs.org:443 (网络)");
  });
});
