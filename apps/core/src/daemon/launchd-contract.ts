import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { systemPorts } from "../kernel/ports.ts";
import { processStart } from "../lanes/records.ts";
import { probeEntry } from "./launchd-probe.ts";
import { nativeTests } from "./rust-fixture.ts";
import { compileCore, shortRoot } from "./service-fixture.ts";
import { writeSettings } from "./settings.ts";

const ports = systemPorts();
const wait = (ms: number) => new Promise<void>((resolve) => ports.scheduler.after(ms, resolve));
async function until(predicate: () => boolean, bound = 30000) {
  const deadline = ports.clock.monotonicMs() + bound;
  while (!predicate()) {
    if (ports.clock.monotonicMs() >= deadline) throw new Error("launchd_contract_timeout");
    await wait(100);
  }
}

function prepare(root: string, id: string) {
  const label = "dev.talktalk.contract." + id + ".core";
  const program = path.join(root, "Contents/MacOS/talktalk-core");
  const plist = path.join(root, label + ".plist");
  const logs = path.join(root, "Library/Logs/talktalk");
  fs.mkdirSync(logs, { recursive: true });
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(path.join(root, "contract.marker"), label);
  writeSettings(root, { path: [root, "/usr/bin"], proxy: { http: "http://localhost:9876" } });
  const built = Bun.spawnSync([process.execPath, "build", "--compile", probeEntry, "--outfile", program], {
    env: { ...process.env },
  });
  assert.equal(built.exitCode, 0);
  const harness = nativeTests();
  function native(action: "render" | "update") {
    const result = Bun.spawnSync([harness, "--exact", "daemon::ops::tests::launchd_contract", "--nocapture"], {
      env: { ...process.env, TT_PROBE_ROOT: root, TT_PROBE_ID: id, TT_PROBE_ACTION: action },
    });
    assert.equal(result.exitCode, 0, "native contract " + action);
    const stdout = result.stdout.toString();
    assert.ok(stdout.includes("1 passed"));
    return stdout;
  }
  const xml = native("render").match(/<\?xml[\s\S]*?<\/plist>/)?.[0];
  assert.ok(xml?.includes(label) && !xml.includes("EnvironmentVariables"));
  if (!xml) throw new Error("missing_plist");
  fs.writeFileSync(plist, xml + "\n");
  function update() {
    fs.copyFileSync(program, program + ".next");
    const forced = /^forced=(true|false)$/m.exec(native("update"))?.[1];
    assert.ok(forced);
    assert.ok(!fs.existsSync(program + ".next"));
    return forced === "true";
  }
  return { plist, update };
}

const invoke = (...args: string[]) =>
  Bun.spawnSync(["/bin/launchctl", ...args], { env: { PATH: "/usr/bin:/bin" }, stderr: "ignore" });

const act = (...args: string[]) => assert.equal(invoke(...args).exitCode, 0, args[0]);

export async function realLaunchd() {
  if (process.platform !== "darwin" || process.env["TT_REAL_LAUNCHD"] !== "1") throw new Error("owner_opt_in_required");
  const binary = compileCore();
  const uid = process.getuid?.();
  assert.ok(uid !== undefined);
  const id = ports.ids.next().toLowerCase();
  const root = shortRoot();
  const domain = "gui/" + uid,
    target = domain + "/dev.talktalk.contract." + id + ".core";
  function state() {
    const result = invoke("print", target);
    if (result.exitCode === 113) return undefined;
    assert.equal(result.exitCode, 0);
    const own = result.stdout.toString();
    assert.ok(own.startsWith(target + " = {"));
    return {
      running: /^\s*state = running$/m.test(own),
      pid: Number(/^\s*pid = (\d+)$/m.exec(own)?.[1]),
      clean: /^\s*last exit code = 0$/m.test(own),
      runs: Number(/^\s*runs = (\d+)$/m.exec(own)?.[1]),
    };
  }
  const boot = path.join(root, "boot.json"),
    child = path.join(root, "child.json");
  const ready = async (previous = 0) => {
    await until(
      () => fs.existsSync(boot) && fs.existsSync(child) && JSON.parse(fs.readFileSync(boot, "utf8")).pid !== previous,
    );
    const data: { pid: number; minimal: boolean } = JSON.parse(fs.readFileSync(boot, "utf8"));
    assert.ok(data.minimal);
    assert.equal(state()?.pid, data.pid);
    return data.pid;
  };
  const stopLanes = () =>
    Bun.spawnSync([binary, "lanes", "stop-all"], { env: { TALKTALK_CONTROL_DIR: root, HOME: root } });
  let loaded = false;
  try {
    const { plist, update } = prepare(root, id);
    assert.equal(state(), undefined);
    const before = fs.statSync(plist, { bigint: true });
    act("bootstrap", domain, plist);
    loaded = true;
    let pid = await ready();
    const lane: { pid: number; valid: boolean; detached: boolean } = JSON.parse(fs.readFileSync(child, "utf8"));
    assert.ok(lane.valid && lane.detached);
    const stamp = processStart(lane.pid);
    assert.ok(stamp);
    const alive = () => assert.equal(processStart(lane.pid), stamp);
    act("kill", "SIGKILL", target);
    pid = await ready(pid);
    alive();
    act("kill", "SIGTERM", target);
    await until(() => state()?.clean === true && !state()?.running, 10000);
    const stopped = state()?.runs;
    assert.ok(Number.isSafeInteger(stopped));
    await wait(12000);
    assert.equal(state()?.running, false);
    assert.equal(state()?.runs, stopped);
    alive();
    act("kickstart", target);
    pid = await ready(pid);
    let forced = 0;
    for (let i = 0; i < 20; i++) {
      if (update()) forced++;
      pid = await ready(pid);
      alive();
      const now = fs.statSync(plist, { bigint: true });
      assert.equal(now.ino, before.ino);
      assert.equal(now.mtimeNs, before.mtimeNs);
    }
    act("bootout", target);
    await until(() => state() === undefined);
    loaded = false;
    alive();
    const cleanup = stopLanes();
    assert.equal(cleanup.exitCode, 0);
    assert.equal(JSON.parse(cleanup.stdout.toString()).stopped.length, 1);
    await until(() => processStart(lane.pid) !== stamp);
    console.log(
      `SIGKILL repaired, requested SIGTERM exited 0, graceful updates ${20 - forced}, forced kickstart -k ${forced}, plist writes 0, setsid lane stopped after bootout`,
    );
  } finally {
    if (loaded) {
      invoke("bootout", target);
      await until(() => state() === undefined);
    }
    assert.equal(stopLanes().exitCode, 0, "contract lane cleanup failed");
    fs.rmSync(root, { recursive: true, force: true });
  }
}
