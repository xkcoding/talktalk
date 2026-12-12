import { expect, test } from "bun:test";

import { failureChecks, runTrials } from "./acceptance.ts";
import { deliveryMs, summarize } from "./metrics.ts";
import { posterFixture } from "./testing.ts";

test("INV-CLOSED-002: background permission failures never request authorization or open the shell", async () => {
  const cases = await failureChecks();
  expect(cases.map((c) => c.result)).toEqual([
    "permission_denied",
    "permission_not_determined",
    "poster_unavailable",
    "poster_timeout",
  ]);
  for (const row of cases) {
    expect(row.modes).toEqual(row.result === "poster_unavailable" ? ["status"] : ["status", "post"]);
    expect(row).toMatchObject({ needsYou: 1, retries: 0 });
  }
});

test("INV-CLOSED-002: reject focus changes, windows, Dock tiles and prompts even after a successful post", () => {
  const sample = { before: "terminal", after: "terminal", alive: false, recorded: true, latency: 100 };
  const trials = Array.from({ length: 20 }, (_, i) => ({ ...sample, latency: 100 + i }));
  const seen = { attributed: 20, windows: 0, dock: 0, prompts: 0, duplicates: 0 };
  expect(summarize(trials, seen)).toMatchObject({ pass: true, median: 109.5 });
  expect(() => summarize(trials.slice(1), seen)).toThrow("incomplete");
  for (const problem of [{ windows: 1 }, { dock: 1 }, { prompts: 1 }, { attributed: 19 }, { duplicates: 1 }])
    expect(summarize(trials, { ...seen, ...problem }).pass).toBe(false);
  for (const problem of [{ after: "shell" }, { alive: true }, { recorded: false }])
    expect(summarize([{ ...sample, ...problem }, ...trials.slice(1)], seen).pass).toBe(false);
  expect(
    summarize(
      Array.from({ length: 20 }, () => ({ ...sample, latency: 224 })),
      seen,
    ).pass,
  ).toBe(false);
});

test("delivery timing ignores previous deliveries, other apps and unrelated request ids", () => {
  const start = Date.parse("2026-12-10T04:48:08.850");
  const line =
    '2026-12-10 04:48:08.986 Df usernoted Delivering <NotificationRecord app:"dev.talktalk.shell.notifier" ident:"abc" req:"item:one">';
  const unrelated = [
    line.replace(".986", ".840"),
    line.replace(".notifier", ".other"),
    line.replace("item:one", "item:one2"),
  ].join("\n");
  expect(() => deliveryMs(unrelated, "item:one", start)).toThrow("No matching");
  expect(deliveryMs(unrelated + "\n" + line, "item:one", start)).toBe(136);
});

test("INV-CLOSED-002: rehearse both phases through C10 and repeat the last key exactly twenty times", async () => {
  const f = posterFixture();
  const reports: Record<string, unknown>[] = [];
  const keys: string[] = [];
  const counts = [20, 0, 0, 0, 0, 20, 0, 0, 0, 0, 1];
  let phase = -1;
  await runTrials(20, f.poster, {
    wallMs: () => f.ports.clock.wallMs(),
    question(prompt) {
      if (prompt.startsWith("Ensure shell")) phase++;
      return Promise.resolve("");
    },
    count: () => Promise.resolve(counts.shift() ?? -1),
    front: () => "terminal",
    checkShell(open) {
      expect(open).toBe(phase === 1);
    },
    observe(key) {
      expect(f.posts().at(-1)?.argv[3]).toBe(key);
      keys.push(key);
      return Promise.resolve({ alive: false, latency: keys.length % 41 === 1 ? 800 : 110 });
    },
    report(entry) {
      reports.push(entry);
    },
  });
  expect(counts).toHaveLength(0);
  expect(f.posts()).toHaveLength(82);
  expect(new Set(keys).size).toBe(42);
  for (const start of [0, 41]) {
    expect(new Set(keys.slice(start, start + 21)).size).toBe(21);
    expect(new Set(keys.slice(start + 20, start + 41)).size).toBe(1);
  }
  expect(reports.filter((row) => "median" in row)).toMatchObject([
    { mode: "closed", n: 20, median: 110, pass: true, missingResults: 0 },
    { mode: "open but unfocused", n: 20, median: 110, pass: true, missingResults: 0 },
  ]);
  expect(reports.at(-1)).toEqual({ permissionRows: 1 });
});
