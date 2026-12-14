// macOS-only acceptance instrumentation. Monitor only the spawned PID. Read
// window ownership without capturing pixels, titles or accessibility data.
import assert from "node:assert/strict";

import { systemPorts } from "../../kernel/ports.ts";
import { deliveryEvidence } from "./metrics.ts";
import { POST_BOUND_MS, nativeRunner, type Runner } from "./poster.ts";

const { clock } = systemPorts();
const env = { PATH: "/usr/bin:/bin" };
const sample = `
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
const out = $.NSFileHandle.fileHandleWithStandardOutput;
out.writeData($("ready").dataUsingEncoding($.NSUTF8StringEncoding));
const data = $.NSFileHandle.fileHandleWithStandardInput.availableData;
const pid = Number(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data,$.NSUTF8StringEncoding)));
if (!(pid > 0)) throw Error("missing helper pid");
let windowSeen = false, dock = false, samples = 0;
do {
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  if (app && !app.isNil() && Number(app.activationPolicy) === 0) dock = true;
  const wins = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1,0));
  for (let i=0; i<Number(wins.count); i++) {
    if (Number(wins.objectAtIndex(i).objectForKey("kCGWindowOwnerPID").intValue) === pid) windowSeen = true;
  }
  samples++;
  delay(0.01);
} while (samples < 40);
JSON.stringify({window:windowSeen,dock,samples});
`;

export function command(argv: string[], absent = false) {
  const result = Bun.spawnSync(argv, { env, stdin: "ignore", timeout: 10000 });
  if (absent && result.exitCode === 1) return "";
  assert.equal(result.exitCode, 0, argv[0] + " failed");
  return result.stdout.toString().trim();
}

export function running(binary: string) {
  return command(["/usr/bin/pgrep", "-x", binary], true) !== "";
}

async function monitor() {
  const child = Bun.spawn(["/usr/bin/osascript", "-l", "JavaScript", "-e", sample], {
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 7000,
  });
  const reader = child.stdout.getReader();
  const ready = await reader.read();
  let sent: Promise<unknown> | undefined;
  assert.equal(new TextDecoder().decode(ready.value), "ready", "window probe failed to start");
  return {
    watch(pid: number) {
      sent = Promise.resolve(child.stdin.write(String(pid))).then(() => child.stdin.end());
    },
    async result() {
      await sent;
      let json = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        json += new TextDecoder().decode(chunk.value);
      }
      assert.equal(await child.exited, 0, "window probe failed");
      const value: { window: boolean; dock: boolean; samples: number } = JSON.parse(json);
      assert.equal(value.samples, 40);
      return value;
    },
  };
}

export function liveProbe() {
  let start = 0;
  let requests = 0;
  let viewer: Awaited<ReturnType<typeof monitor>> | undefined;
  const last = new Map<string, string>();
  const runner: Runner = {
    fingerprint: (files) => nativeRunner.fingerprint(files),
    spawn(argv, environment) {
      if (argv[0] === "/usr/bin/codesign" || argv[1] === "status") return nativeRunner.spawn(argv, environment);
      if (argv[1] === "request") requests++;
      assert.equal(argv[1], "post", "unexpected permission request");
      assert.ok(viewer);
      start = clock.wallMs();
      const child = nativeRunner.spawn(argv, environment);
      assert.ok(child.pid);
      viewer.watch(child.pid);
      return child;
    },
  };
  return {
    runner,
    async preparePost() {
      viewer = await monitor();
    },
    async observe(key: string) {
      assert.ok(viewer);
      const surface = await viewer.result();
      await Bun.sleep(Math.max(0, start + POST_BOUND_MS - clock.wallMs()));
      const alive = running("notifier");
      const predicate =
        'process == "usernoted" AND eventMessage CONTAINS "dev.talktalk.shell.notifier" AND eventMessage CONTAINS ' +
        JSON.stringify(key);
      const log = command(["/usr/bin/log", "show", "--last", "15s", "--style", "compact", "--predicate", predicate]);
      const evidence = deliveryEvidence(log, key, start, last.get(key));
      assert.ok(evidence.uuid, "missing usernoted record ID");
      last.set(key, evidence.uuid);
      return { ...surface, ...evidence, alive, prompt: requests > 0 };
    },
  };
}
