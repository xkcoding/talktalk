import { describe, expect, test } from "bun:test";
import path from "node:path";

import type { RiskId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  allowsTaskScope,
  ApprovalCard,
  buildApprovalAnswerCommand,
  offeredApprovalActions,
  type ApprovalAnswerCommand,
  type DecisionForTier,
} from "../../src/approval/index.ts";
import { StatusNowProvider } from "../../src/status/index.ts";
import { FIXED_NOW_MS, makeApprovalProjection } from "./fixtures.ts";

describe("INV-SURFACE-002 tier 3 approval rules", () => {
  test.each<readonly [string, readonly RiskId[]]>([
    ["irreversible", ["irreversible"]],
    ["credential", ["credential"]],
    ["trust_config", ["trust_config"]],
    ["mixed external + credential", ["external", "credential"]],
    ["mixed scope + trust_config", ["scope", "trust_config"]],
  ])("INV-SURFACE-002: %s omits 本任务内允许 from the DOM and never uses primary accent", (_label, risks) => {
    const projection = makeApprovalProjection({
      risks,
      // Even if a buggy upstream includes allow_for_task in offers, tier 3 must suppress it.
      offers: ["allow_once", "allow_for_task", "deny"],
    });
    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => FIXED_NOW_MS },
        createElement(ApprovalCard, {
          projection,
          onCommand: () => undefined,
          defaultExpanded: true,
        }),
      ),
    );

    expect(html).not.toContain("本任务内允许");
    expect(html).not.toContain('data-testid="approval-allow-for-task"');
    expect(html).not.toContain('data-testid="approval-grant-scope"');
    expect(html).toContain('data-testid="approval-allow-once"');
    expect(html).toContain("button--danger-soft");
    expect(html).not.toContain("button--primary");
    expect(allowsTaskScope(projection.approval)).toBe(false);
    expect(offeredApprovalActions(projection.approval)).toEqual(["allow_once", "deny"]);
  });

  test("INV-SURFACE-002: tier 3 answer command only accepts allow_once or deny at runtime and type level", () => {
    const projection = makeApprovalProjection({ risks: ["irreversible"] });
    const allowOnce: ApprovalAnswerCommand<3> = buildApprovalAnswerCommand(projection.attentionId, 3, "allow_once");
    const deny: ApprovalAnswerCommand<3> = buildApprovalAnswerCommand(projection.attentionId, 3, "deny", "拒绝删除");
    expect(allowOnce).toEqual({
      kind: "answer",
      attentionId: projection.attentionId,
      tier: 3,
      decision: "allow_once",
    });
    expect(deny.decision).toBe("deny");
    expect(deny.note).toBe("拒绝删除");

    // Compile-time check: DecisionForTier<3> excludes "allow_for_task".
    type HasTaskScope = "allow_for_task" extends DecisionForTier<3> ? true : false;
    const hasTaskScope: HasTaskScope = false;
    expect(hasTaskScope).toBe(false);

    const repoRoot = path.resolve(import.meta.dir, "../../../..");
    const fixture = path.join(repoRoot, "apps/shell/test/fixtures/approval-tier3-no-task-scope.tsx");
    const tsc = path.join(repoRoot, "node_modules/.bin/tsc");
    const res = Bun.spawnSync(
      [
        tsc,
        "--ignoreConfig",
        "--noEmit",
        "--strict",
        "--jsx",
        "react-jsx",
        "--module",
        "Preserve",
        "--moduleResolution",
        "bundler",
        "--allowImportingTsExtensions",
        "--skipLibCheck",
        fixture,
      ],
      { cwd: repoRoot, stdout: "pipe", stderr: "pipe", env: process.env },
    );
    const out = `${res.stdout.toString()}\n${res.stderr.toString()}`;
    expect(res.exitCode).not.toBe(0);
    expect(out).toContain("allow_for_task");
  });
});
