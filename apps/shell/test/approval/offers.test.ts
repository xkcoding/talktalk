import { describe, expect, test } from "bun:test";

import type { Decision } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ApprovalCard, resolveApprovalOwnerAction } from "../../src/approval/index.ts";
import { StatusNowProvider } from "../../src/status/index.ts";
import { FIXED_NOW_MS, makeApprovalProjection } from "./fixtures.ts";

// Review finding 3: the card's controls and the commands it builds follow the core's `offers`.
function render(offers: readonly Decision[], stale = false): string {
  const projection = makeApprovalProjection({ risks: ["external"], offers: [...offers] });
  return renderToStaticMarkup(
    createElement(
      StatusNowProvider,
      { value: () => FIXED_NOW_MS },
      createElement(ApprovalCard, { projection, onCommand: () => undefined, stale }),
    ),
  );
}

describe("approval offers", () => {
  test("offers [deny] renders only 拒绝, live and stale", () => {
    for (const stale of [false, true]) {
      const html = render(["deny"], stale);
      expect(html).not.toContain('data-testid="approval-allow-once"');
      expect(html).not.toContain('data-testid="approval-allow-for-task"');
      expect(html).toContain('data-testid="approval-deny"');
    }
  });

  test("offers [allow_once] renders no 拒绝", () => {
    const html = render(["allow_once"]);
    expect(html).toContain('data-testid="approval-allow-once"');
    expect(html).not.toContain('data-testid="approval-deny"');
  });

  test("the resolver builds no command for a decision the core did not offer", () => {
    const denyOnly = makeApprovalProjection({ risks: ["external"], offers: ["deny"] });
    expect(resolveApprovalOwnerAction(denyOnly, "allow_once")).toBeNull();
    expect(resolveApprovalOwnerAction(denyOnly, "allow_for_task")).toBeNull();
    expect(resolveApprovalOwnerAction(denyOnly, "deny")).not.toBeNull();
    const allowOnly = makeApprovalProjection({ risks: ["external"], offers: ["allow_once"] });
    expect(resolveApprovalOwnerAction(allowOnly, "deny")).toBeNull();
  });
});
