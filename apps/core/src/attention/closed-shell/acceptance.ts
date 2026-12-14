// Owner-assisted run. The foreground app, shell state, helper lifetime,
// delivery timestamp and candidate result are checked independently.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";

import { drive } from "../../kernel/fakes.ts";
import { systemPorts } from "../../kernel/ports.ts";
import { readCandidate } from "../candidate-records.ts";
import { NotificationWorker } from "../candidate.ts";
import { needsYouCount } from "../count.ts";
import type { NotificationPoster } from "../poster.ts";
import { enter, observedFixture, originFields } from "../testing/observed.ts";
import { fakePermission } from "../testing/permission.ts";
import { processFixture } from "./injection.ts";
import { deliveryMs, summarize, type Observation } from "./metrics.ts";
import { NotificationPermissions, registerNotifierSettings } from "./permission.ts";
import { ClosedShellPoster, nativeRunner, POST_BOUND_MS } from "./poster.ts";
import { posterFixture } from "./testing.ts";

const app = path.resolve(import.meta.dir, "../../../../../target/release/bundle/macos/talktalk.app");
const execPath = path.join(app, "Contents/MacOS/talktalk-core");
const { clock } = systemPorts();
function command(argv: string[], absent = false) {
  const result = Bun.spawnSync(argv, { env: { PATH: "/usr/bin:/bin" }, stdin: "ignore", timeout: 10000 });
  if (absent && result.exitCode === 1) return "";
  assert.equal(result.exitCode, 0, argv[0] + " failed");
  return result.stdout.toString().trim();
}
function front() {
  const tool = "/usr/bin/lsappinfo";
  const details = command([tool, "info", "-only", "bundleID", command([tool, "front"])]);
  const id = details.match(/"CFBundleIdentifier"\s*=\s*"([^"]+)"/)?.[1];
  assert.ok(id, "missing frontmost bundle id");
  return id;
}
function running(binary: string) {
  return command(["/usr/bin/pgrep", "-x", binary], true) !== "";
}
function checkShell(open: boolean) {
  assert.equal(running("talktalk-shell"), open, "wrong shell state");
}
function delivery(key: string, start: number) {
  const predicate = 'process == "usernoted" AND eventMessage CONTAINS "dev.talktalk.shell.notifier"';
  return deliveryMs(
    command(["/usr/bin/log", "show", "--last", "15s", "--style", "compact", "--predicate", predicate]),
    key,
    start,
  );
}

async function trials(n: number) {
  assert.ok(Number.isSafeInteger(n) && n >= 20, "--trials requires at least 20");
  assert.ok(process.stdin.isTTY, "live trials require the owner observing the screen");
  let start = 0;
  const poster = new ClosedShellPoster({
    execPath,
    runner: {
      fingerprint: (files) => nativeRunner.fingerprint(files),
      spawn(argv, env) {
        if (argv[1] === "post") start = clock.wallMs();
        return nativeRunner.spawn(argv, env);
      },
    },
  });
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const count = async (question: string) => {
    const answer = await rl.question(question + " (count): ");
    assert.match(answer, /^\d+$/);
    return Number(answer);
  };
  try {
    await runTrials(n, poster, {
      question: (prompt) => rl.question(prompt),
      count,
      wallMs: () => clock.wallMs(),
      front,
      checkShell,
      async observe(key) {
        await Bun.sleep(Math.max(0, start + POST_BOUND_MS - clock.wallMs()));
        return { alive: running("notifier"), latency: delivery(key, start) };
      },
      report: (entry) => console.log(JSON.stringify(entry)),
    });
  } finally {
    rl.close();
  }
}

interface TrialIO {
  question(prompt: string): Promise<string>;
  count(prompt: string): Promise<number>;
  wallMs(): number;
  front(): string;
  checkShell(open: boolean): void;
  observe(key: string): Promise<Pick<Observation, "alive" | "latency">>;
  report(entry: Record<string, unknown>): void;
}

export async function runTrials(n: number, poster: Pick<ClosedShellPoster, "post" | "status">, io: TrialIO) {
  const permission = await poster.status();
  assert.equal(permission, "authorized", "authorize via shell onboarding first");
  const fixture = observedFixture({ volatileForTests: true });
  fixture.ports.time.jumpWall(io.wallMs() - fixture.ports.clock.wallMs());
  const store = fixture.open();
  let content: Parameters<NotificationPoster["post"]>[0] | undefined;
  const worker = new NotificationWorker(store, {
    poster: {
      post(input) {
        content = input;
        return poster.post(input);
      },
    },
    permission: fakePermission(permission),
  });
  let pass = true;
  try {
    io.report({ app, permission, boundMs: POST_BOUND_MS });
    for (const open of [false, true]) {
      const mode = open ? "open but unfocused" : "closed";
      await io.question(
        "Ensure shell is " + mode + ". Watch windows, Dock, prompts and attribution. Press Enter to post. ",
      );
      const samples: Observation[] = [];
      for (let i = 0; i <= n; i++) {
        const id = "question_" + Number(open) + "_" + i;
        const fields = { ...originFields(store), changeId: "notify-check-" + Number(open) + "-" + i };
        assert.ok((await enter(store, "question", id, "pending", fields)).ok);
        io.checkShell(open);
        const before = io.front();
        assert.notEqual(before, "dev.talktalk.shell");
        assert.ok(await worker.runOnce());
        const after = io.front();
        io.checkShell(open);
        const candidate = store
          .snapshot(["notification_candidates"])
          .records.map(readCandidate)
          .find((row) => row.id === id);
        assert.ok(candidate, "missing candidate");
        const recorded = candidate.result !== undefined;
        io.report({ mode, i, before, after, key: candidate.key, result: candidate.result, recorded });
        assert.equal(candidate.result, "posted");
        assert.equal(candidate.key, content?.identifier);
        const sample = { before, after, recorded, ...(await io.observe(candidate.key)) };
        io.report({ mode, i, ...sample });
        if (i === 0) {
          io.report({ firstPostMs: sample.latency, excludedFromWarm: true });
          if (sample.alive || before !== after) pass = false;
        } else samples.push(sample);
      }
      const observed = {
        attributed: await io.count("Warm banners with correct name and icon"),
        windows: await io.count("Warm posts showing a helper window"),
        dock: await io.count("Warm posts showing or bouncing a helper Dock tile"),
        prompts: await io.count("Warm posts prompting for permission"),
      };
      assert.ok(content);
      await io.question(
        "Expand the last notification group. Watch for duplicate entries during " + n + " re-posts. Press Enter. ",
      );
      for (let i = 0; i < n; i++) {
        io.checkShell(open);
        const before = io.front();
        assert.notEqual(before, "dev.talktalk.shell");
        assert.equal(await poster.post(content), "posted");
        const after = io.front();
        io.checkShell(open);
        const { alive, latency } = await io.observe(content.identifier);
        io.report({ mode, repost: i + 1, key: content.identifier, before, after, alive, latency });
        if (before !== after || alive) pass = false;
      }
      const summary = summarize(samples, {
        ...observed,
        duplicates: await io.count("Re-posts producing duplicate entries"),
      });
      io.report({ mode, ...summary });
      pass = pass && summary.pass;
    }
    const rows = await io.count("System Settings > Notifications rows for the product");
    io.report({ permissionRows: rows });
    assert.ok(rows === 1 && pass, "acceptance targets missed");
  } finally {
    store.close();
  }
}

// Replace only the process boundary. Exercise C10 claim, posting, result
// persistence and count against a fresh store for each fault.
export async function failureChecks(bundleExecutable?: string) {
  const results = [];
  for (const [expected, fault] of [
    ["permission_denied", { code: 3 }],
    ["permission_not_determined", { code: 4 }],
    ["poster_unavailable", { missing: true }],
    ["poster_timeout", { hang: true }],
  ] as const) {
    const fixture = observedFixture();
    registerNotifierSettings(fixture.registry);
    const store = fixture.open();
    const f = bundleExecutable ? processFixture(bundleExecutable) : posterFixture();
    const source = new NotificationPermissions(store, f.poster);
    try {
      // Revoke or lose the helper between the last observation and the post.
      await source.start();
      assert.equal(source.get().value, "authorized");
      Object.assign(f.control, fault);
      const checks = f.control.checks;
      assert.ok((await enter(store, "question", "question_failure", "pending")).ok);
      assert.equal(needsYouCount(store).counter.value, 1);
      const worker = new NotificationWorker(store, { poster: source, permission: source });
      const pending = worker.runOnce();
      assert.equal(await ("ports" in f ? drive(f.ports.time, pending) : pending), true);
      const processResult = "finish" in f ? await f.finish() : undefined;
      const [row] = store.snapshot(["notification_candidates"]).records.map(readCandidate);
      assert.equal(row?.result, expected);
      assert.equal(row?.status, "pending");
      const needsYou = needsYouCount(store).counter.value;
      const retries = f.control.checks - checks - 1;
      assert.equal(needsYou, 1);
      assert.equal(retries, 0);
      assert.equal(f.posts().length, f.control.missing ? 0 : 1);
      assert.equal(f.control.kills, f.control.hang ? 1 : 0);
      const permission = source.get().value;
      if (f.control.code === 3) assert.equal(permission, "denied");
      if (f.control.code === 4) assert.equal(permission, "not_determined");
      const modes = f.calls.filter((c) => c.argv[0] !== "/usr/bin/codesign").map((c) => c.argv[1]);
      assert.deepEqual(modes, f.control.missing ? ["status"] : ["status", "post"]);
      results.push({ result: row.result, retries, needsYou, modes, kills: f.control.kills, ...processResult });
    } finally {
      source.stop();
      store.close();
    }
  }
  return results;
}

if (import.meta.main) {
  const scratch = path.resolve(import.meta.dir, "../../../../../target/tmp");
  mkdirSync(scratch, { recursive: true });
  process.env["TMPDIR"] = scratch;
  const [mode, value] = Bun.argv.slice(2);
  if (mode === "--trials") await trials(Number(value));
  else if (mode === "--failures")
    console.log({ injection: "synthetic grant, real child faults", cases: await failureChecks(execPath) });
  else throw new Error("usage: bun acceptance.ts --trials 20 | --failures");
}
