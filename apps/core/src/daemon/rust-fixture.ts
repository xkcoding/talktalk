import fs from "node:fs";
import path from "node:path";

// Bun's isolated HOME has no Rust toolchain. Reuse the native test harness
// built by the shell nextest tasks. Refuse missing, stale or zero-test runs.
const repo = path.resolve(import.meta.dir, "../../../..");
export function harnessCandidates(target: string) {
  // Search both Cargo layouts without walking every dependency and incremental build.
  return ["deps/talktalk_shell-*", "build/talktalk-shell/*/out/talktalk_shell-*"]
    .flatMap((pattern) => Array.from(new Bun.Glob(pattern).scanSync({ cwd: target, absolute: true })))
    .filter((p) => /\/talktalk_shell-[0-9a-f]+$/.test(p));
}

export function nativeTests() {
  const target = path.join(repo, "target/debug");
  const sources = new Bun.Glob("apps/shell/src-tauri/src/daemon/**/*.rs");
  const latest = Math.max(
    ...Array.from(sources.scanSync({ cwd: repo, absolute: true }), (p) => fs.statSync(p).mtimeMs),
  );
  const files = harnessCandidates(target)
    .map((file) => ({ file, time: fs.statSync(file).mtimeMs }))
    .filter((c) => c.time >= latest)
    .toSorted((a, b) => b.time - a.time);
  for (const { file } of files) {
    const list = Bun.spawnSync([file, "--list"], { env: { ...process.env } });
    if (list.exitCode === 0 && list.stdout.toString().includes("daemon::version::tests::")) return file;
  }
  throw new Error("Build the current shell tests with cargo test --locked -p talktalk-shell --lib --no-run");
}
function rustMetric(name: string, key: string) {
  const run = Bun.spawnSync([nativeTests(), "--exact", name, "--nocapture"], { env: { ...process.env } });
  const stdout = run.stdout.toString();
  const match = new RegExp(key + "=(\\d+)").exec(stdout);
  if (run.exitCode !== 0 || !stdout.includes("1 passed") || !match) throw new Error("native metric failed: " + name);
  return Number(match[1]);
}

export const plistWrites = () =>
  rustMetric("daemon::ops::tests::inv_daemon_001_inv_daemon_004_stop_start_and_update", "plist_writes");
export const automaticUpdates = () =>
  rustMetric(
    "daemon::version::tests::inv_daemon_005_persists_across_sessions_and_failures",
    "automatic_updates_per_pair",
  );
