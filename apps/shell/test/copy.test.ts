import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { ERROR_CODES, errorFrom } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { BannerHost } from "../src/app/BannerHost.tsx";
import { FrameDemo } from "../src/app/FrameDemo.tsx";
import { AppFrame, createModuleRegistry } from "../src/app/index.ts";
import { StaleActionButton } from "../src/app/StaleActionButton.tsx";
import {
  counter,
  ENTITIES,
  formatDuration,
  formatElapsed,
  labelOf,
  REASONS,
  RISKS,
  specOf,
  STATUS,
  StatusCapsule,
  StatusIndicator,
  StatusNowProvider,
  type ReasonCode,
  type ReasonOf,
  type StatusKey,
} from "../src/status/index.ts";
import { RiskChip } from "../src/status/RiskChip.tsx";
import { StateCatalogue } from "../src/status/StateCatalogue.tsx";
import { createTauriCoreControl } from "../src/transport/core-control.ts";
import { formatCommandError } from "../src/transport/errors.ts";

const INTERNAL_TERMS = ["lane", "outbox", "generation", "receipt", "attempt", "mandate", "quiescence"] as const;
const ALLOWED_LATIN = new Set([
  "GitHub",
  "macOS",
  "Mac",
  "OpenSpec",
  "PR",
  "CI",
  "Codex",
  "Claude",
  "Code",
  "Bot",
  "U4",
  "KB",
  "MB",
  "GB",
]);

export interface CopyViolation {
  readonly rule: "english-sentence" | "mixed-script-spacing" | "straight-quote" | "internal-term" | "punctuation";
  readonly text: string;
  readonly detail: string;
}

export function checkCopy(text: string): CopyViolation[] {
  const out: CopyViolation[] = [];

  if (text.includes('"')) {
    out.push({ rule: "straight-quote", text, detail: 'use “” instead of straight "' });
  }

  for (const term of INTERNAL_TERMS) {
    if (new RegExp(`\\b${term}\\b`, "i").test(text)) {
      out.push({ rule: "internal-term", text, detail: `internal term "${term}" is forbidden in UI copy` });
    }
  }

  // Strip allowed official multi-word names like "Claude Code" before checking English sentences.
  const withoutOfficial = text.replaceAll("Claude Code", "");
  const latinRuns = withoutOfficial.match(/[A-Za-z]+(?:\s+[A-Za-z]+)+/g) ?? [];
  for (const run of latinRuns) {
    const words = run.split(/\s+/);
    if (words.some((w) => !ALLOWED_LATIN.has(w))) {
      out.push({ rule: "english-sentence", text, detail: `English phrase "${run}"` });
    }
  }

  if (/\p{Script=Han}[A-Za-z0-9]/u.test(text) || /[A-Za-z0-9]\p{Script=Han}/u.test(text)) {
    out.push({
      rule: "mixed-script-spacing",
      text,
      detail: "missing half-width space between Chinese and Latin/digit",
    });
  }

  if (/\s[%°]/.test(text)) {
    out.push({ rule: "mixed-script-spacing", text, detail: "no space before % or °" });
  }

  if (/[，。：；？！（）“”‘’《》]\s|\s[，。：；？！（）“”‘’《》]/.test(text)) {
    out.push({ rule: "punctuation", text, detail: "no space adjacent to full-width punctuation" });
  }

  return out;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/** Extract all visible text segments plus aria-label and title attribute values from rendered HTML. */
function extractRenderedCopy(html: string): string[] {
  const withoutStyleOrSvg = html
    .replace(/<style[\s\S]*?<\/style>/giu, "")
    .replace(/<script[\s\S]*?<\/script>/giu, "")
    .replace(/<svg[\s\S]*?<\/svg>/giu, "");
  const items: string[] = [];

  for (const match of withoutStyleOrSvg.matchAll(/\b(?:aria-label|title)="([^"]*)"/giu)) {
    const value = decodeHtmlEntities(match[1] ?? "").trim();
    if (value.length > 0) items.push(value);
  }

  const stripped = withoutStyleOrSvg.replace(/<[^>]+>/gu, "\n");
  for (const part of stripped.split("\n")) {
    const value = decodeHtmlEntities(part).trim();
    if (value.length > 0 && value !== "·") items.push(value);
  }
  return items;
}

// The stale stamp renders local wall-clock time; the 更新于 14:02 assertion needs a fixed zone.
const originalTz = process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeAll(() => {
  process.env["TZ"] = "UTC";
});
afterAll(() => {
  process.env["TZ"] = originalTz;
});

describe("Chinese-only copy rules (voice.md)", () => {
  test("fails on fixture strings with English sentence, missing space, straight quote, and 'outbox'", () => {
    expect(checkCopy("Connection lost, please retry later.").map((v) => v.rule)).toContain("english-sentence");
    expect(checkCopy("完成3项").map((v) => v.rule)).toContain("mixed-script-spacing");
    expect(checkCopy('点击 "启动" 按钮').map((v) => v.rule)).toContain("straight-quote");
    expect(checkCopy("等待 outbox 刷新").map((v) => v.rule)).toContain("internal-term");
  });

  test("extractRenderedCopy catches English or forbidden copy inside rendered aria-label/title/text", () => {
    const badHtml = '<nav aria-label="Main navigation"><button title="retry outbox">完成3项</button></nav>';
    const rules = new Set(extractRenderedCopy(badHtml).flatMap((s) => checkCopy(s).map((v) => v.rule)));
    expect(rules.has("english-sentence")).toBe(true);
    expect(rules.has("internal-term")).toBe(true);
    expect(rules.has("mixed-script-spacing")).toBe(true);
  });

  test("rendered AppFrame, BannerHost, StaleActionButton, error table, and core-control copy pass voice.md", async () => {
    const unavailable = await createTauriCoreControl(() => Promise.reject({ code: "unknown_command" })).kickstart();
    const failed = await createTauriCoreControl(() => Promise.reject(new Error("boom"))).kickstart();
    const unavailableReason = !unavailable.ok ? unavailable.reason : "";
    const failedReason = !failed.ok ? failed.reason : "";

    const emptyHtml = renderToStaticMarkup(createElement(AppFrame, { registry: createModuleRegistry() }));

    const moduleRegistry = createModuleRegistry([
      {
        id: "demo-tasks",
        label: "任务",
        icon: "list-todo",
        order: 1,
        render: (ctx) =>
          createElement(StaleActionButton, {
            label: "接受",
            stale: ctx.stale,
            onPress: () => undefined,
          }),
      },
    ]);

    const disconnectedHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => 1_765_375_320_000 },
        createElement(AppFrame, {
          registry: moduleRegistry,
          stale: true,
          asOf: "2026-12-10T14:02:00.000Z",
          liveAnnouncement: labelOf("core.disconnected"),
          banner: createElement(BannerHost, {
            items: [
              {
                id: "core",
                status: "core.disconnected",
                asOf: "2026-12-10T14:02:00.000Z",
                detailNote: failedReason,
                action: {
                  label: "启动",
                  inactive: true,
                  inactiveReason: unavailableReason,
                  onPress: () => undefined,
                },
              },
            ],
          }),
        }),
      ),
    );

    const versionMismatchHtml = renderToStaticMarkup(
      createElement(BannerHost, {
        items: [
          {
            id: "core-ver",
            status: "core.disconnected",
            reason: "core.disconnected.version_mismatch",
            asOf: "2026-12-10T14:02:00.000Z",
          },
        ],
      }),
    );

    const renderedCopy = [
      ...extractRenderedCopy(emptyHtml),
      ...extractRenderedCopy(disconnectedHtml),
      ...extractRenderedCopy(versionMismatchHtml),
    ];

    // Confirm real rendered nav aria-labels, title, banner, stale stamp, and reason copy were captured.
    expect(renderedCopy).toContain("主导航");
    expect(renderedCopy).toContain("模块导航");
    expect(renderedCopy).toContain("躬行");
    expect(renderedCopy).toContain("核心未运行");
    expect(renderedCopy).toContain("更新于 14:02");
    expect(renderedCopy).toContain("启动");
    expect(renderedCopy.some((s) => s.includes(unavailableReason))).toBe(true);
    expect(renderedCopy).toContain(failedReason);

    const formattedAndErrors: string[] = [
      formatDuration(800),
      formatDuration(41_000),
      formatDuration(192_000),
      formatElapsed(3_660_000),
      counter("tasks", 3),
      counter("unread", 12),
      ...ERROR_CODES.map((code) => formatCommandError(errorFrom(code, "test")).message),
    ];

    const violations = [...renderedCopy, ...formattedAndErrors].flatMap((s) => checkCopy(s));
    expect(violations).toEqual([]);
  });

  test("rendered StatusIndicator, StatusCapsule, RiskChip, and registry copy pass voice.md", () => {
    const parts: string[] = [
      renderToStaticMarkup(
        createElement(StatusCapsule, { statuses: ["task.waiting_approval", "task.running"], counter: "tasks" }),
      ),
    ];
    for (const risk of Object.keys(RISKS)) {
      if (
        risk === "scope" ||
        risk === "external" ||
        risk === "irreversible" ||
        risk === "credential" ||
        risk === "trust_config"
      ) {
        parts.push(renderToStaticMarkup(createElement(RiskChip, { risk })));
      }
    }
    for (const key of Object.keys(STATUS)) {
      const entity = key.slice(0, key.indexOf("."));
      if (!(entity in ENTITIES)) continue;
      for (const entityEntry of Object.values(ENTITIES)) {
        for (const statusKey of entityEntry.states) {
          if (statusKey !== key) continue;
          const spec = specOf(statusKey);
          const firstReason: ReasonCode | undefined = spec.defaultReason ?? spec.reasons[0];
          const props: {
            status: StatusKey;
            placement: "row";
            reason?: ReasonOf<StatusKey>;
          } = { status: statusKey, placement: "row" };
          if (firstReason !== undefined) props.reason = firstReason;
          parts.push(renderToStaticMarkup(createElement(StatusIndicator, props)));
        }
      }
    }

    const renderedRegistryStrings = parts.flatMap((html) => extractRenderedCopy(html));
    expect(renderedRegistryStrings.length).toBeGreaterThan(50);

    const allRegistryStrings: string[] = [
      ...renderedRegistryStrings,
      ...Object.values(ENTITIES).map((e) => e.label),
      ...Object.values(REASONS),
      ...Object.values(STATUS)
        .filter((s) => "after" in s && s.after !== undefined)
        .map((s) => ("after" in s && s.after !== undefined ? s.after.label : "")),
    ];

    const violations = allRegistryStrings.flatMap((s) => checkCopy(s));
    expect(violations).toEqual([]);
  });

  test("rendered StateCatalogue and every FrameDemo screen pass voice.md", () => {
    const screens: readonly (readonly [string, string])[] = [
      ["StateCatalogue", renderToStaticMarkup(createElement(StateCatalogue))],
      ...["no-module", "one-module", "unknown-icon", "connection"].map(
        (mode) => [`FrameDemo:${mode}`, renderToStaticMarkup(createElement(FrameDemo, { mode }))] as const,
      ),
    ];

    const copyByScreen = new Map(screens.map(([name, html]) => [name, extractRenderedCopy(html)]));
    const catalogueCopy = copyByScreen.get("StateCatalogue") ?? [];
    // Sentinels prove the screens' own headings, notes and aria-labels were captured.
    for (const sentinel of ["躬行 · 状态目录", "状态种类", "实体", "经过的状态", "计时规则", "下一步"]) {
      expect(catalogueCopy).toContain(sentinel);
    }
    expect(copyByScreen.get("FrameDemo:one-module")).toContain("第 1 项任务记录");
    expect(copyByScreen.get("FrameDemo:connection")).toContain("壳层基础变更");

    // The catalogue's placement column lists registry keys (`W H R`); spec: keys may stay Latin.
    const placementKeys = new Set<string>(Object.values(STATUS).flatMap((spec) => spec.where));
    const isKeyList = (text: string): boolean => text.split(/\s+/u).every((token) => placementKeys.has(token));
    const violations = screens.flatMap(([name]) =>
      (copyByScreen.get(name) ?? [])
        .filter((text) => !isKeyList(text))
        .flatMap((text) => checkCopy(text).map((v) => `${name}: ${v.rule}: ${v.detail}: ${v.text}`)),
    );
    expect(violations).toEqual([]);
  });
});
