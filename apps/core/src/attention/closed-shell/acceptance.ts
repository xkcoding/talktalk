// Owner-assisted run. The foreground app, shell state, helper lifetime,
// delivery timestamp and candidate result are checked independently.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";

import { systemPorts } from "../../kernel/ports.ts";
import { readCandidate } from "../candidate-records.ts";
import { NotificationWorker } from "../candidate.ts";
import type { NotificationPoster } from "../poster.ts";
import { enter, observedFixture, originFields } from "../testing/observed.ts";
import { fakePermission } from "../testing/permission.ts";
import { deliveryMs, summarize, type Observation } from "./metrics.ts";
import { ClosedShellPoster, nativeRunner, POST_BOUND_MS } from "./poster.ts";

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
  const permission = await poster.status();
  assert.equal(permission, "authorized", "authorize via shell onboarding first");
  const fixture = observedFixture();
  fixture.ports.time.jumpWall(clock.wallMs() - fixture.ports.clock.wallMs());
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
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const count = async (question: string) => {
    const answer = await rl.question(question + " (count): ");
    assert.match(answer, /^\d+$/);
    return Number(answer);
  };
  let pass = true;
  try {
    console.log({ app, permission, boundMs: POST_BOUND_MS });
    for (const open of [false, true]) {
      const mode = open ? "open but unfocused" : "closed";
      await rl.question(
        "Ensure shell is " + mode + ". Watch windows, Dock, prompts and attribution. Press Enter to post. ",
      );
      const samples: Observation[] = [];
      for (let i = 0; i <= n; i++) {
        const id = "question_" + Number(open) + "_" + i;
        const fields = { ...originFields(store), changeId: "notify-check-" + Number(open) + "-" + i };
        assert.ok((await enter(store, "question", id, "pending", fields)).ok);
        checkShell(open);
        const before = front();
        assert.notEqual(before, "dev.talktalk.shell");
        assert.ok(await worker.runOnce());
        const after = front();
        checkShell(open);
        const candidate = store
          .snapshot(["notification_candidates"])
          .records.map(readCandidate)
          .find((row) => row.id === id);
        assert.ok(candidate, "missing candidate");
        const recorded = candidate.result !== undefined;
        console.log({ mode, i, before, after, key: candidate.key, result: candidate.result, recorded });
        assert.equal(candidate.result, "posted");
        await Bun.sleep(Math.max(0, start + POST_BOUND_MS - clock.wallMs()));
        const sample = { before, after, recorded, alive: running("notifier"), latency: delivery(candidate.key, start) };
        console.log({ mode, i, ...sample });
        if (i === 0) {
          console.log({ firstPostMs: sample.latency, excludedFromWarm: true });
          if (sample.alive || before !== after) pass = false;
        } else samples.push(sample);
      }
      const observed = {
        attributed: await count("Warm banners with correct name and icon"),
        windows: await count("Warm posts showing a helper window"),
        dock: await count("Warm posts showing or bouncing a helper Dock tile"),
        prompts: await count("Warm posts prompting for permission"),
      };
      assert.ok(content);
      await rl.question(
        "Expand the last notification group. Watch for duplicate entries during " + n + " re-posts. Press Enter. ",
      );
      for (let i = 0; i < n; i++) {
        checkShell(open);
        const before = front();
        assert.notEqual(before, "dev.talktalk.shell");
        assert.equal(await poster.post(content), "posted");
        const after = front();
        checkShell(open);
        await Bun.sleep(Math.max(0, start + POST_BOUND_MS - clock.wallMs()));
        const alive = running("notifier");
        const latency = delivery(content.identifier, start);
        console.log({ mode, repost: i + 1, key: content.identifier, before, after, alive, latency });
        if (before !== after || alive) pass = false;
      }
      const summary = summarize(samples, {
        ...observed,
        duplicates: await count("Re-posts producing duplicate entries"),
      });
      console.log({ mode, ...summary });
      pass = pass && summary.pass;
    }
    const rows = await count("System Settings > Notifications rows for the product");
    console.log({ permissionRows: rows });
    assert.ok(rows === 1 && pass, "acceptance targets missed");
  } finally {
    store.close();
    rl.close();
  }
}

if (import.meta.main) {
  const scratch = path.resolve(import.meta.dir, "../../../../../target/tmp");
  mkdirSync(scratch, { recursive: true });
  process.env["TMPDIR"] = scratch;
  const [mode, value] = Bun.argv.slice(2);
  if (mode === "--trials") await trials(Number(value));
  else throw new Error("usage: bun acceptance.ts --trials 20");
}
