import { describe, expect, test } from "bun:test";

import { ERROR_CODES, errorFrom } from "@talktalk/protocol";

import { FIRST_LAUNCH_POEM, FIRST_LAUNCH_SLOGAN, FIRST_LAUNCH_SOURCE, formatStaleClock } from "../src/app/index.ts";
import { counter, ENTITIES, formatDuration, formatElapsed, REASONS, RISKS, STATUS } from "../src/status/index.ts";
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

describe("Chinese-only copy rules (voice.md)", () => {
  test("fails on fixture strings with English sentence, missing space, straight quote, and 'outbox'", () => {
    expect(checkCopy("Connection lost, please retry later.").map((v) => v.rule)).toContain("english-sentence");
    expect(checkCopy("完成3项").map((v) => v.rule)).toContain("mixed-script-spacing");
    expect(checkCopy('点击 "启动" 按钮').map((v) => v.rule)).toContain("straight-quote");
    expect(checkCopy("等待 outbox 刷新").map((v) => v.rule)).toContain("internal-term");
  });

  test("every frame string, error table message, core-control copy, and formatted output passes voice.md", async () => {
    const unavailable = await createTauriCoreControl(() => Promise.reject({ code: "unknown_command" })).kickstart();
    const failed = await createTauriCoreControl(() => Promise.reject(new Error("boom"))).kickstart();

    const frameStrings: string[] = [
      "躬行",
      "主导航",
      "模块导航",
      "启动",
      FIRST_LAUNCH_SLOGAN,
      FIRST_LAUNCH_POEM,
      FIRST_LAUNCH_SOURCE,
      formatStaleClock("2026-12-10T14:02:00.000Z") ?? "",
      formatDuration(800),
      formatDuration(41_000),
      formatDuration(192_000),
      formatElapsed(3_660_000),
      counter("tasks", 3),
      counter("unread", 12),
      ...ERROR_CODES.map((code) => formatCommandError(errorFrom(code, "test")).message),
    ];
    if (!unavailable.ok) frameStrings.push(unavailable.reason);
    if (!failed.ok) frameStrings.push(failed.reason);

    const violations = frameStrings.flatMap((s) => checkCopy(s));
    expect(violations).toEqual([]);
  });

  test("every registry state label, slow label, reason, risk, and entity label passes voice.md", () => {
    const registryStrings: string[] = [];
    for (const entity of Object.values(ENTITIES)) {
      registryStrings.push(entity.label);
    }
    for (const spec of Object.values(STATUS)) {
      if (spec.label !== null) registryStrings.push(spec.label);
      if ("after" in spec && spec.after !== undefined) registryStrings.push(spec.after.label);
    }
    for (const reason of Object.values(REASONS)) {
      registryStrings.push(reason);
    }
    for (const risk of Object.values(RISKS)) {
      registryStrings.push(risk.label);
    }

    const violations = registryStrings.flatMap((s) => checkCopy(s));
    expect(violations).toEqual([]);
  });
});
