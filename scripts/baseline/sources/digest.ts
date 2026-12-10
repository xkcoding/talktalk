// The owner's weekly digest: a Codex app automation (automation.toml + its run memory.md).
// Only schedule fields and per-section status flags are extracted; no content leaves this module.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { expandHome, type Config } from "../lib/io.ts";

export interface DigestSchedule {
  readonly kind: string;
  readonly status: string;
  readonly rrule: string;
  readonly executionEnvironment: string;
  readonly autoArchive: boolean;
}

const tomlString = (text: string, key: string): string =>
  new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m").exec(text)?.[1]?.replaceAll("\\n", " | ") ?? "";

export function parseSchedule(toml: string): DigestSchedule {
  return {
    kind: tomlString(toml, "kind"),
    status: tomlString(toml, "status"),
    rrule: tomlString(toml, "rrule"),
    executionEnvironment: tomlString(toml, "execution_environment"),
    autoArchive: /^auto_archive\s*=\s*true/m.test(toml),
  };
}

export interface DigestSection {
  /** First YYYY-MM-DD in the heading (the issue or check date). */
  readonly date: string;
  readonly published: boolean;
  /** Delivered later than its run ("补发"). */
  readonly lateDelivery: boolean;
  /** The owner had to ask before learning the state ("用户询问/追问"). */
  readonly ownerAsked: boolean;
  /** The run stopped on a human step (login, phone/CUA verification). */
  readonly blockedOnHuman: boolean;
}

/** `## ` sections of memory.md that carry a date, reduced to status flags. */
export function parseDigestMemory(markdown: string): DigestSection[] {
  const sections: DigestSection[] = [];
  for (const block of markdown.split(/^## /m).slice(1)) {
    const heading = block.split("\n", 1)[0] ?? "";
    const date = /(\d{4}-\d{2}-\d{2})/.exec(heading)?.[1];
    if (date === undefined) continue;
    sections.push({
      date,
      published: /已发布|发布成功|补发成功/.test(block),
      lateDelivery: /补发/.test(block),
      ownerAsked: /用户[^，。；\n]{0,8}(询问|追问|来问)/.test(block),
      blockedOnHuman: /手机验证|验证码|人工验证|登录失效|CUA/.test(block),
    });
  }
  return sections;
}

/** Fridays (UTC dates) in [start, end): the weekly digest's due dates. */
export function weeklyDueDates(startIso: string, endIso: string, weekday = 5): string[] {
  const out: string[] = [];
  const end = Date.parse(endIso);
  for (let t = Date.parse(startIso); t < end; t += 86_400_000) {
    const day = new Date(t);
    if (day.getUTCDay() === weekday) out.push(day.toISOString().slice(0, 10));
  }
  return out;
}

/** Due dates with no automation run within ±2 days. */
export function missedCycles(dueDates: readonly string[], runTimestamps: readonly string[]): string[] {
  const window = 2 * 86_400_000;
  return dueDates.filter((due) => {
    const at = Date.parse(`${due}T00:00:00Z`);
    return !runTimestamps.some((ts) => Math.abs(Date.parse(ts) - at) <= window);
  });
}

export function loadDigest(config: Config): { schedule: DigestSchedule | undefined; sections: DigestSection[] } {
  const dir = expandHome(config.history.digestAutomation);
  const toml = path.join(dir, "automation.toml");
  const memory = path.join(dir, "memory.md");
  return {
    schedule: existsSync(toml) ? parseSchedule(readFileSync(toml, "utf8")) : undefined,
    sections: existsSync(memory) ? parseDigestMemory(readFileSync(memory, "utf8")) : [],
  };
}
