import { describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  EvidenceChecklist,
  requiredConfirmationIds,
  shortSha,
  tamperFlagConfirmationId,
} from "../../src/review/index.ts";
import { labelOf, StatusNowProvider } from "../../src/status/index.ts";
import { CANDIDATE_SHA_A, HEAD_SHA_A, makeEvidenceBundle, REVIEW_NOW_MS, TARGET_SHA_A } from "./fixtures.ts";

describe("EvidenceChecklist: passed, failed, manual, needs-owner-review, tamper flags, binding, denied counts", () => {
  test("renders command results with exit code, duration, redacted tail, manual and needs-owner-review checkboxes", () => {
    const bundle = makeEvidenceBundle({ ignoredFilesReused: true });
    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(EvidenceChecklist, {
          bundle,
          confirmedIds: new Set(["item-manual-1"]),
        }),
      ),
    );

    // Binding SHAs (short display + full in title), ignoredFilesReused, denied counts, fix rounds.
    expect(html).toContain(`候选 ${shortSha(CANDIDATE_SHA_A)}`);
    expect(html).toContain(`title="${CANDIDATE_SHA_A}"`);
    expect(html).toContain(`头部 ${shortSha(HEAD_SHA_A)}`);
    expect(html).toContain(`title="${HEAD_SHA_A}"`);
    expect(html).toContain(`目标 ${shortSha(TARGET_SHA_A)}`);
    expect(html).toContain(`title="${TARGET_SHA_A}"`);
    expect(html).toContain("已复用忽略文件");
    expect(html).toContain("拦截路径 2 处 · 拦截主机 1 处");
    expect(html).toContain("自动修复 1/2 轮");

    // Command rows: passed + failed with exit code, duration, expandable redacted tail.
    expect(html).toContain("bun test apps/shell/test/approval/card.test.ts");
    expect(html).toContain("退出码 0");
    expect(html).toContain("0.4 秒");
    expect(html).toContain(labelOf("step.done"));

    expect(html).toContain("bun test apps/shell/test/approval/tier3.test.ts");
    expect(html).toContain("退出码 1");
    expect(html).toContain("1.9 秒");
    expect(html).toContain(labelOf("step.failed"));
    expect(html).toContain("expected allow_for_task absent [REDACTED]");

    // Manual and needs-owner-review checklist items with checkboxes.
    expect(html).toContain("手动检查");
    expect(html).toContain("需你检查");
    expect(html).toContain("没有可执行的验证命令；默认检查已运行");
    expect(html).toContain('data-testid="confirm-item-item-manual-1"');
    expect(html).toContain('data-testid="confirm-item-item-review-1"');
  });

  test("renders all tamper flags above the checklist and requires each flag to be confirmed", () => {
    const bundle = makeEvidenceBundle({
      flags: [
        { kind: "tests_removed", detail: "删除了 apps/shell/test/approval/card.test.ts" },
        { kind: "verification_changed", detail: "tasks.md 中的验证命令与派发时不一致" },
        { kind: "checkbox_without_evidence", detail: "任务 1.3 已勾选但没有通过记录" },
        { kind: "outside_worktree", detail: "修改了工作区外路径 /tmp/leak" },
        { kind: "secret_in_diff", detail: "改动中出现令牌格式片段" },
      ],
    });

    const required = requiredConfirmationIds(bundle.evidence);
    expect(required).toContain(tamperFlagConfirmationId(0, "tests_removed"));
    expect(required).toContain(tamperFlagConfirmationId(4, "secret_in_diff"));
    expect(required).toContain("item-manual-1");
    expect(required).toContain("item-review-1");
    expect(required).toHaveLength(7);

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => REVIEW_NOW_MS },
        createElement(EvidenceChecklist, {
          bundle,
          confirmedIds: new Set<string>(),
        }),
      ),
    );

    // Tamper flags appear BEFORE the verification checks and owner checklist.
    expect(html.indexOf('data-testid="evidence-tamper-flags"')).toBeLessThan(
      html.indexOf('data-testid="evidence-checks"'),
    );
    expect(html).toContain("测试被删除或跳过");
    expect(html).toContain("验证命令被改动");
    expect(html).toContain("任务在缺少证据时被勾选");
    expect(html).toContain("工作区外存在文件改动");
    expect(html).toContain('data-testid="confirm-flag-0"');
    expect(html).toContain('data-testid="confirm-flag-4"');
  });

  test("renders inline partial-data error without empty state when evidence fails to load", () => {
    const html = renderToStaticMarkup(
      createElement(EvidenceChecklist, {
        bundle: null,
        confirmedIds: new Set<string>(),
        evidenceError: {
          message: "无法读取验证证据：文件校验未通过。",
          nextStep: "任务记录仍在，请稍后重试读取。",
        },
      }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("无法读取验证证据");
    expect(html).not.toContain('data-testid="empty-poem"');
  });
});
