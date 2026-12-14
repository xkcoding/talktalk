// Live or owner-assisted run. The foreground app, shell state, helper lifetime,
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
import { focusReport, summarize, type Observation, type ProbeData } from "./metrics.ts";
import { NotificationPermissions, registerNotifierSettings } from "./permission.ts";
import { ClosedShellPoster, POST_BOUND_MS } from "./poster.ts";
import { command, running, liveProbe } from "./probe.ts";
import { posterFixture } from "./testing.ts";

const app = path.resolve(import.meta.dir, "../../../../../target/release/bundle/macos/talktalk.app");
const execPath = path.join(app, "Contents/MacOS/talktalk-core");
const { clock } = systemPorts();
function front() {
  const tool = "/usr/bin/lsappinfo";
  const details = command([tool, "info", "-only", "bundleID", command([tool, "front"])]);
  const id = details.match(/"CFBundleIdentifier"\s*=\s*"([^"]+)"/)?.[1];
  assert.ok(id, "missing frontmost bundle id");
  return id;
}
function checkShell(open: boolean) {
  assert.equal(running("talktalk-shell"), open, "wrong shell state");
}
async function trials(n: number, owner: boolean) {
  assert.ok(Number.isSafeInteger(n) && n >= 20, "--trials requires at least 20");
  if (owner) assert.ok(process.stdin.isTTY, "owner observations require a terminal");
  checkShell(false);
  const probe = liveProbe();
  const poster = new ClosedShellPoster({ execPath, runner: probe.runner });
  const rl = owner ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
  let launched: string | undefined;
  try {
    await runTrials(n, poster, {
      ...(rl
        ? {
            question: (prompt: string) => rl.question(prompt),
            async count(prompt: string) {
              const answer = await rl.question(prompt + " (count): ");
              assert.match(answer, /^\d+$/);
              return Number(answer);
            },
          }
        : {
            async preparePhase(open: boolean) {
              if (!open) return;
              checkShell(false);
              command(["/usr/bin/open", "-g", app]);
              await Bun.sleep(2000);
              launched = command(["/usr/bin/pgrep", "-x", "talktalk-shell"]);
              assert.match(launched, /^\d+$/);
            },
          }),
      wallMs: () => clock.wallMs(),
      front,
      checkShell,
      preparePost: () => probe.preparePost(),
      waitForFocus: () => Bun.sleep(500),
      observe: (key) => probe.observe(key),
      report: (entry) => console.log(JSON.stringify(entry)),
    });
  } finally {
    rl?.close();
    if (launched && /^\d+$/.test(launched)) {
      command([
        "/usr/bin/osascript",
        "-l",
        "JavaScript",
        "-e",
        `
        ObjC.import("AppKit");
        const shell=$.NSRunningApplication.runningApplicationWithProcessIdentifier(${launched});
        if (!shell.isNil() && ObjC.unwrap(shell.bundleURL.path) === ${JSON.stringify(app)}) shell.terminate;
      `,
      ]);
    }
  }
}

interface TrialIO {
  preparePhase?(open: boolean): Promise<void>;
  preparePost?(): Promise<void>;
  waitForFocus?(): Promise<void>;
  question?(prompt: string): Promise<string>;
  count?(prompt: string): Promise<number>;
  wallMs(): number;
  front(): string;
  checkShell(open: boolean): void;
  observe(key: string): Promise<Pick<Observation, "alive" | "latency"> & Partial<ProbeData>>;
  report(entry: Record<string, unknown>): void;
}

function validProbe(t: Partial<ProbeData>) {
  return (
    t.samples !== undefined &&
    t.samples > 0 &&
    typeof t.window === "boolean" &&
    typeof t.dock === "boolean" &&
    typeof t.prompt === "boolean" &&
    typeof t.presented === "boolean" &&
    typeof t.replaced === "boolean"
  );
}

// Pause before starting the sampler. Any change during a post still counts.
async function baseline(io: TrialIO, open: boolean) {
  io.checkShell(open);
  if (open && io.waitForFocus) {
    let left = 180;
    while (io.front() === "dev.talktalk.shell") {
      if (left === 180) io.report({ paused: "Switch away from the shell to continue" });
      assert.ok(left-- > 0, "shell remained focused");
      await io.waitForFocus();
      io.checkShell(open);
    }
  }
  await io.preparePost?.();
  const before = io.front();
  assert.notEqual(before, "dev.talktalk.shell");
  return before;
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
    io.report({ app: path.basename(app), permission, boundMs: POST_BOUND_MS });
    for (const open of [false, true]) {
      const mode = open ? "open but unfocused" : "closed";
      await io.question?.(
        "Ensure shell is " + mode + ". Watch windows, Dock, prompts and attribution. Press Enter to post. ",
      );
      await io.preparePhase?.(open);
      const samples: (Observation & Partial<ProbeData>)[] = [];
      let replacements = 0;
      let extraPostFailures = 0;
      for (let i = 0; i <= n; i++) {
        const id = "question_" + Number(open) + "_" + i;
        const fields = { ...originFields(store), changeId: "notify-check-" + Number(open) + "-" + i };
        assert.ok((await enter(store, "question", id, "pending", fields)).ok);
        const before = await baseline(io, open);
        assert.ok(await worker.runOnce());
        const focus = focusReport(before, io.front());
        io.checkShell(open);
        const candidate = store
          .snapshot(["notification_candidates"])
          .records.map(readCandidate)
          .find((row) => row.id === id);
        assert.ok(candidate, "missing candidate");
        const recorded = candidate.result !== undefined;
        io.report({ mode, i, ...focus, key: candidate.key, result: candidate.result, recorded });
        assert.equal(candidate.result, "posted");
        assert.equal(candidate.key, content?.identifier);
        const sample = { ...focus, recorded, ...(await io.observe(candidate.key)) };
        io.report({ mode, i, ...sample });
        if (i === 0) {
          io.report({ firstPostMs: sample.latency, excludedFromWarm: true });
          if (sample.alive || focus.frontmostChanged || sample.window || sample.dock || sample.prompt)
            extraPostFailures++;
        } else samples.push(sample);
      }
      if (!io.count) assert.ok(samples.every(validProbe), "missing live evidence");
      const observed = io.count
        ? {
            attributed: await io.count("Warm banners with correct name and icon"),
            windows: await io.count("Warm posts showing a helper window"),
            dock: await io.count("Warm posts showing or bouncing a helper Dock tile"),
            prompts: await io.count("Warm posts prompting for permission"),
          }
        : {
            attributed: null,
            windows: samples.filter((t) => t.window).length,
            dock: samples.filter((t) => t.dock).length,
            prompts: samples.filter((t) => t.prompt).length,
          };
      assert.ok(content);
      await io.question?.(
        "Expand the last notification group. Watch for duplicate entries during " + n + " re-posts. Press Enter. ",
      );
      for (let i = 0; i < n; i++) {
        const before = await baseline(io, open);
        assert.equal(await poster.post(content), "posted");
        const focus = focusReport(before, io.front());
        io.checkShell(open);
        const evidence = await io.observe(content.identifier);
        if (!io.count) assert.ok(validProbe(evidence), "missing repost evidence");
        if (evidence.replaced) replacements++;
        io.report({ mode, repost: i + 1, key: content.identifier, ...focus, ...evidence });
        if (focus.frontmostChanged || evidence.alive || evidence.window || evidence.dock || evidence.prompt)
          extraPostFailures++;
      }
      const summary = summarize(samples, {
        ...observed,
        duplicates: io.count ? await io.count("Re-posts producing duplicate entries") : n - replacements,
      });
      const presented = samples.filter((t) => t.presented).length;
      const phasePassed = summary.pass && extraPostFailures === 0 && (summary.attributed !== null || presented === n);
      io.report({ mode, ...summary, replacements, presented, extraPostFailures, pass: phasePassed });
      pass = pass && phasePassed;
    }
    if (io.count) {
      const rows = await io.count("System Settings > Notifications rows for the product");
      io.report({ permissionRows: rows });
      assert.equal(rows, 1, "unexpected permission rows");
    } else io.report({ permissionRows: null, ownerChecks: "5.2" });
    assert.ok(pass, "acceptance targets missed");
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
  const [mode, value, flag] = Bun.argv.slice(2);
  if (mode === "--trials" && (!flag || flag === "--owner")) await trials(Number(value), flag === "--owner");
  else if (mode === "--failures")
    console.log({ injection: "synthetic grant, real child faults", cases: await failureChecks(execPath) });
  else throw new Error("usage: bun acceptance.ts --trials 20 [--owner] | --failures");
}
