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
  const sample = { frontmostChanged: false, alive: false, recorded: true, latency: 100 };
  const trials = Array.from({ length: 20 }, (_, i) => ({ ...sample, latency: 100 + i }));
  const seen = { attributed: 20, windows: 0, dock: 0, prompts: 0, duplicates: 0 };
  expect(summarize(trials, seen)).toMatchObject({ pass: true, median: 109.5 });
  expect(() => summarize(trials.slice(1), seen)).toThrow("incomplete");
  for (const problem of [{ windows: 1 }, { dock: 1 }, { prompts: 1 }, { attributed: 19 }, { duplicates: 1 }])
    expect(summarize(trials, { ...seen, ...problem }).pass).toBe(false);
  for (const problem of [{ frontmostChanged: true }, { alive: true }, { recorded: false }])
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

test("INV-CLOSED-002: unattended measurements require real evidence and leave visual observations pending", async () => {
  const f = posterFixture();
  const reports: Record<string, unknown>[] = [];
  let trial = 0;
  await runTrials(20, f.poster, {
    wallMs: () => f.ports.clock.wallMs(),
    preparePhase: () => Promise.resolve(),
    front: () => "terminal",
    checkShell() {},
    observe() {
      trial++;
      return Promise.resolve({
        alive: false,
        latency: 120,
        window: false,
        dock: false,
        samples: 12,
        presented: true,
        replaced: (trial - 1) % 41 >= 21,
        prompt: false,
      });
    },
    report: (row) => {
      reports.push(row);
    },
  });
  expect(reports.filter((row) => "median" in row)).toMatchObject(
    [0, 1].map(() => ({
      n: 20,
      median: 120,
      windows: 0,
      dock: 0,
      prompts: 0,
      duplicates: 0,
      replacements: 20,
      attributed: null,
      presented: 20,
      pass: true,
    })),
  );
  expect(reports.at(-1)).toEqual({ permissionRows: null, ownerChecks: "5.2" });
});

test("INV-CLOSED-002: every report keeps external frontmost IDs private while counting focus changes", async () => {
  const f = posterFixture();
  const reports: Record<string, unknown>[] = [];
  const shell = "dev.talktalk.shell";
  const helper = shell + ".notifier";
  const external = ["invalid", "private", "fixture"].join(".");
  const lookalike = helper + ".invalid";
  const pairs = [
    [external, external],
    [external, lookalike],
    [external, shell],
    [helper, external],
  ];
  let reads = 0;
  const result = await runTrials(20, f.poster, {
    wallMs: () => f.ports.clock.wallMs(),
    front() {
      const index = Math.floor(reads / 2) % 41;
      const pair = index === 21 ? [external, helper] : pairs[index];
      const side = reads++ % 2;
      return pair?.[side] ?? external;
    },
    checkShell() {},
    count: (prompt) => Promise.resolve(prompt.startsWith("Warm banners") ? 20 : prompt.startsWith("System") ? 1 : 0),
    observe: () => Promise.resolve({ alive: false, latency: 100 }),
    report: (row) => {
      reports.push(row);
    },
  }).catch((failure: unknown) => failure);
  const output = JSON.stringify(reports);
  expect([external, lookalike].some((id) => output.includes(id))).toBe(false);
  expect(result).toMatchObject({ message: "acceptance targets missed" });
  expect(reports.filter((row) => "focusChanges" in row).map((row) => row["focusChanges"])).toEqual([3, 3]);
  const posts = reports.filter((row) => "i" in row || "repost" in row);
  expect(posts).toHaveLength(124);
  for (const row of posts) {
    const i = row["i"];
    const repost = row["repost"] === 1;
    expect(row["frontmostChanged"]).toBe(i === 1 || i === 2 || i === 3 || repost);
    expect(row["becameTalktalk"]).toBe(i === 2 || repost);
    expect(row["talktalkBefore"]).toBe(i === 3 ? helper : undefined);
    expect(row["talktalkAfter"]).toBe(i === 2 ? shell : repost ? helper : undefined);
  }
});

test("macOS replacement requires removing the previous UUID of this key, even with updatedExisting false", async () => {
  const { deliveryEvidence } = await import("./metrics.ts");
  const start = Date.parse("2026-12-13T20:07:25.800");
  const record = '<NotificationRecord app:"dev.talktalk.shell.notifier" ident:"one" req:"item:a" uuid:"new">';
  const prefix = "2026-12-13 20:07:25.897 Df usernoted ";
  const log = [
    prefix + "Delivering " + record + " to [ .alert ]: updatedExisting: false",
    prefix + "Presenting " + record + " as banner",
  ].join("\n");
  const removed =
    prefix + "_removeDelivered: Removed [" + record.replace("new", "old").replaceAll('"', '\\134"') + "]\n";
  expect(deliveryEvidence(removed + log, "item:a", start, "old")).toMatchObject({
    latency: 97,
    presented: true,
    replaced: true,
    uuid: "new",
  });
  expect(deliveryEvidence(log, "item:a", start, "old").replaced).toBe(false);
  expect(deliveryEvidence(removed.replace("item:a", "item:b") + log, "item:a", start, "old").replaced).toBe(false);
  expect(deliveryEvidence(log.split("\n")[0] ?? "", "item:a", start).presented).toBe(false);
});

test("a center-only warm delivery cannot pass the automated banner check", async () => {
  const f = posterFixture();
  let posts = 0;
  const attempt = runTrials(20, f.poster, {
    wallMs: () => f.ports.clock.wallMs(),
    preparePhase: () => Promise.resolve(),
    front: () => "terminal",
    checkShell() {},
    observe() {
      posts++;
      return Promise.resolve({
        alive: false,
        latency: 120,
        window: false,
        dock: false,
        samples: 40,
        presented: posts !== 2,
        replaced: (posts - 1) % 41 >= 21,
        prompt: false,
      });
    },
    report() {},
  });
  const error = await attempt.catch((failure: unknown) => failure);
  expect(error).toMatchObject({ message: "acceptance targets missed" });
});

test("wait before a background trial if the shell is frontmost, without counting a skipped post", async () => {
  const f = posterFixture();
  let waiting = false,
    pauses = 0;
  await runTrials(20, f.poster, {
    wallMs: () => f.ports.clock.wallMs(),
    preparePhase(open) {
      waiting = open;
      return Promise.resolve();
    },
    waitForFocus() {
      expect(f.posts()).toHaveLength(41);
      pauses++;
      waiting = false;
      return Promise.resolve();
    },
    front: () => (waiting ? "dev.talktalk.shell" : "terminal"),
    checkShell() {},
    observe: () =>
      Promise.resolve({
        alive: false,
        latency: 120,
        window: false,
        dock: false,
        samples: 10,
        prompt: false,
        presented: true,
        replaced: true,
      }),
    report() {},
  });
  expect(pauses).toBe(1);
  expect(f.posts()).toHaveLength(82);
});

test("the phase summary counts warm-up UI and re-post focus changes as failures", async () => {
  const f = posterFixture();
  const summaries: Record<string, unknown>[] = [];
  let reads = 0;
  const attempt = runTrials(20, f.poster, {
    wallMs: () => f.ports.clock.wallMs(),
    front: () => (++reads === 2 * (41 + 22) ? "other" : "terminal"),
    checkShell() {},
    observe: () =>
      Promise.resolve({
        alive: false,
        latency: 120,
        window: f.posts().length === 1,
        dock: false,
        samples: 40,
        prompt: false,
        presented: true,
        replaced: true,
      }),
    report(row) {
      if ("median" in row) summaries.push(row);
    },
  });
  const result = await attempt.catch((failure: unknown) => failure);
  expect(summaries.map((row) => row["pass"])).toEqual([false, false]);
  expect(result).toMatchObject({ message: "acceptance targets missed" });
});
