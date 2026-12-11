import { describe, expect, test } from "bun:test";
import path from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { canMorph, iconSpring, STROKE_PX as ICON_STROKE_PX, strokeFor } from "../../src/icons/index.ts";
import { useConfirm } from "../../src/icons/useConfirm.ts";
import { CountBadge } from "../../src/status/Counts.tsx";
import { formatCount } from "../../src/status/format.ts";
import {
  aggregate,
  badgeCount,
  counter,
  formatDuration,
  formatElapsed,
  KINDS,
  LONG_TASK_MS,
  nextStatusMark,
  resolveStatusPresentation,
  specOf,
  type StatusKey,
} from "../../src/status/index.ts";
import { iconMorph } from "../../src/theme/motion.ts";

function ConfirmProbe({ rest, done }: { readonly rest: "copy" | "sun"; readonly done: "check" | "moon" }) {
  const state = useConfirm(rest, done);
  return createElement("span", null, state.icon);
}

describe("INV-SHELL-003 registry-driven status and icon components", () => {
  test("approval.sending and question.sending switch to slow label at 15 s", () => {
    for (const key of ["approval.sending", "question.sending"] as const) {
      const before = resolveStatusPresentation(key, "label", 14_999, undefined, false);
      const after = resolveStatusPresentation(key, "label", 15_000, undefined, false);
      expect(before.visible).toBe(true);
      expect(before.label).toBe(specOf(key).label);
      expect(after.visible).toBe(true);
      expect(after.label).toBe(specOf(key).after?.label ?? null);
      expect(after.label).toBe("等待对方确认");
      expect(nextStatusMark(specOf(key), 0)).toBe(15_000);
    }
  });

  test("task.running freezes upright at 60 s and updates elapsed time each minute", () => {
    const running = resolveStatusPresentation("task.running", "row", LONG_TASK_MS - 1, undefined, false);
    expect(running.mode).toBe("spin");
    expect(running.elapsedText).toBeNull();
    expect(nextStatusMark(specOf("task.running"), 10_000)).toBe(LONG_TASK_MS);

    const frozen = resolveStatusPresentation("task.running", "row", LONG_TASK_MS, undefined, false);
    expect(frozen.mode).toBe("still");
    expect(frozen.elapsedText).toBe("1 分");
    expect(nextStatusMark(specOf("task.running"), LONG_TASK_MS)).toBe(120_000);

    const twoMin = resolveStatusPresentation("task.running", "row", 125_000, undefined, false);
    expect(twoMin.mode).toBe("still");
    expect(twoMin.elapsedText).toBe("2 分");

    const reduced = resolveStatusPresentation("task.running", "row", 5_000, undefined, true);
    expect(reduced.mode).toBe("breathe");
  });

  test("aggregation follows registry priority order", () => {
    const ordered: StatusKey[] = [
      "task.waiting_approval", // needs_owner (1)
      "task.outcome_unknown", // unknown (2)
      "task.failed", // error (3)
      "task.blocked", // warning (4)
      "task.running", // active (5)
      "task.queued", // queued (6)
      "task.done", // success (7)
      "task.cancelled", // ended (8)
      "bot.idle", // idle (9)
    ];

    expect(aggregate(["task.running", "task.failed", "task.waiting_approval"])).toBe("task.waiting_approval");
    expect(aggregate(["task.running", "task.failed", "task.outcome_unknown"])).toBe("task.outcome_unknown");
    expect(aggregate(["task.done", "task.queued", "task.running"])).toBe("task.running");
    expect(aggregate([])).toBeNull();

    for (let i = 0; i < ordered.length - 1; i += 1) {
      const hi = ordered[i];
      const lo = ordered[i + 1];
      if (hi !== undefined && lo !== undefined) {
        expect(KINDS[specOf(hi).kind].priority).toBeLessThan(KINDS[specOf(lo).kind].priority);
        expect(aggregate([lo, hi])).toBe(hi);
      }
    }
  });

  test("icon morph spring stays within 400 ms budget and respects declared pairs", () => {
    expect(iconMorph.settleMs).toBeLessThanOrEqual(400);
    expect(iconSpring()).toEqual({
      stiffness: iconMorph.stiffness,
      damping: iconMorph.damping,
    });
    expect(canMorph("copy", "check")).toBe(true);
    expect(canMorph("check", "copy")).toBe(false);
    expect(canMorph("sun", "moon")).toBe(true);
    expect(canMorph("moon", "sun")).toBe(true);
    expect(canMorph("copy", "settings")).toBe(false);
  });

  test("icon stroke rule renders 1.25 / 1.5 / 1.75 px at sizes 14 / 16 / 20", () => {
    expect(ICON_STROKE_PX[14]).toBe(1.25);
    expect(ICON_STROKE_PX[16]).toBe(1.5);
    expect(ICON_STROKE_PX[20]).toBe(1.75);
    // strokeWidth * (size / 24) === rendered CSS px stroke.
    expect((strokeFor(14) * 14) / 24).toBeCloseTo(1.25, 2);
    expect((strokeFor(16) * 16) / 24).toBeCloseTo(1.5, 2);
    expect((strokeFor(20) * 20) / 24).toBeCloseTo(1.75, 2);
  });

  test("formats durations, elapsed times, and capped counts per states.md §5", () => {
    expect(formatDuration(800)).toBe("0.8 秒");
    expect(formatDuration(41_000)).toBe("41 秒");
    expect(formatDuration(192_000)).toBe("3 分 12 秒");
    expect(formatElapsed(3_660_000)).toBe("1 小时 1 分");
    expect(counter("tasks", 2)).toBe("2 个任务");
    expect(badgeCount("unread", 120)).toBe("99+");
    expect(badgeCount("unread", 9)).toBe("9");
    expect(formatCount(12_000)).toBe("1.2 万");
    expect(formatCount(12)).toBe("12");
    expect(renderToStaticMarkup(createElement(CountBadge, { counter: "unread", n: 0 }, "铃"))).toBe("铃");
    expect(renderToStaticMarkup(createElement(CountBadge, { counter: "unread", n: 120 }, "铃"))).toContain("99+");

    // useConfirm rejects non-reverting pairs and starts at the rest icon for valid pairs.
    expect(renderToStaticMarkup(createElement(ConfirmProbe, { rest: "copy", done: "check" }))).toContain("copy");
    expect(() => renderToStaticMarkup(createElement(ConfirmProbe, { rest: "sun", done: "moon" }))).toThrow();
  });

  test("INV-SHELL-003: StatusIndicator rejects color, icon, label, and className at typecheck", () => {
    const repoRoot = path.resolve(import.meta.dir, "../../../..");
    const fixture = path.join(repoRoot, "apps/shell/test/fixtures/status-closed-props.tsx");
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
    expect(out).toContain("color");
    expect(out).toContain("icon");
    expect(out).toContain("label");
    expect(out).toContain("className");
  });
});
