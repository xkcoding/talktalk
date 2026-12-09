// S2 runner: launches the Tauri app once per scenario, attaches the external
// frame probe (and scroll driver) to its window, and collects all results.
//
//   bun scripts/run.ts [--variant stock|unlocked|both] [--reps N] [--only a,b] [--cold N] [--manual-scroll]
//   --manual-scroll: do not synthesize scroll events; the operator flings the real trackpad over the
//                    transcript during the scroll / scroll-fling runs (and ~20 s is allowed per run).
//
// Writes results/<variant>/<scenario>/rep<k>/{ready,armed,page,anchor,probe,memory}.json
// and results/summary.json.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const APP = join(ROOT, "app/src-tauri/target/release/bundle/macos/s2-webview-motion.app/Contents/MacOS/s2-webview-motion");
const PROBE = join(ROOT, "tools/bin/frameprobe");
const SCROLLER = join(ROOT, "tools/bin/scroller");
const RESULTS = join(ROOT, "results");
const manualScroll = process.argv.includes("--manual-scroll");
const DURATION_MS = manualScroll ? 20000 : 7000;

const SCENARIOS = [
  "raf-idle", "raf-stream", "scroll", "scroll-fling", "autoscroll",
  "css", "waapi", "motion-layout", "motion-x", "anchor", "idle",
] as const;
const LAB = new Set(["css", "waapi", "motion-layout", "motion-x"]);
const NO_PROBE = new Set(["anchor", "idle", "raf-idle"]);

const argv = process.argv.slice(2);
const arg = (k: string, d: string) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1]! : d;
};
const variants = arg("--variant", "both") === "both" ? ["stock", "unlocked"] : [arg("--variant", "stock")];
const reps = Number(arg("--reps", "2"));
const only = arg("--only", "").split(",").filter(Boolean);
const coldRuns = Number(arg("--cold", "5"));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

async function waitFor(path: string, timeoutMs: number) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (existsSync(path)) {
      await sleep(30);
      return readJson(path);
    }
    await sleep(25);
  }
  throw new Error(`timeout waiting for ${path}`);
}

function webkitPids(): Set<number> {
  const r = Bun.spawnSync(["pgrep", "-f", "com.apple.WebKit"]);
  return new Set(r.stdout.toString().split("\n").filter(Boolean).map(Number));
}

function footprintOf(pids: number[], out: string) {
  const r = Bun.spawnSync(["footprint", "-f", "bytes", "--noCategories", "-j", out, ...pids.map(String)]);
  if (!existsSync(out)) return { error: r.stderr.toString() };
  const j = readJson(out);
  const procs = (j.processes ?? []).map((p: Record<string, unknown>) => ({
    pid: p.pid, name: p.name, footprintBytes: p.footprint,
  }));
  const rss = Bun.spawnSync(["ps", "-o", "pid=,rss=,comm=", "-p", pids.join(",")]).stdout.toString().trim().split("\n")
    .map((l) => l.trim().split(/\s+/)).map(([pid, rss, ...c]) => ({ pid: Number(pid), rssKiB: Number(rss), comm: c.join(" ") }));
  const total = procs.reduce((s: number, p: { footprintBytes: number }) => s + (p.footprintBytes ?? 0), 0);
  return { processes: procs, totalFootprintMiB: total / 2 ** 20, rss, totalRssMiB: rss.reduce((s, p) => s + p.rssKiB, 0) / 1024 };
}

async function runOnce(variant: string, scenario: string, outDir: string) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const before = webkitPids();
  const t0 = Date.now();
  const proc = Bun.spawn([APP], {
    env: {
      ...process.env,
      S2_SCENARIO: scenario,
      S2_DURATION_MS: String(DURATION_MS),
      S2_OUT: outDir,
      S2_T0_MS: String(t0),
      S2_UNLOCK_FPS: variant === "unlocked" ? "1" : "0",
    },
    stdout: "ignore",
    stderr: "ignore",
  });
  try {
    if (scenario === "idle-cold") {
      await waitFor(join(outDir, "ready.json"), 30000);
      await proc.exited;
      await sleep(600);
      return;
    }
    const armed = await waitFor(join(outDir, "armed.json"), 30000);
    const g = armed.geometry;
    const s = g.scale as number;
    const left = (g.inner[0] - g.outer[0]) / s;
    const top = (g.inner[1] - g.outer[1]) / s;
    const winX = g.outer[0] / s;
    const winY = g.outer[1] / s;
    const rect = LAB.has(scenario) ? armed.rects.lab : armed.rects.transcript;
    // Inset transcript ROI to skip the overlay scrollbar and the 1px border.
    const roi = LAB.has(scenario)
      ? [left + rect[0] + 1, top + rect[1] + 14, rect[2] - 2, rect[3] - 15]
      : [left + rect[0], top + rect[1], rect[2] - 18, rect[3]];
    const jobs: Promise<unknown>[] = [];
    if (manualScroll && scenario.startsWith("scroll")) {
      console.log("  >>> now: two-finger fling on the trackpad over the transcript, repeatedly, for ~18 s");
    } else if (scenario === "scroll" || scenario === "scroll-fling") {
      const gx = winX + left + rect[0] + rect[2] / 2;
      const gy = winY + top + rect[1] + rect[3] / 2;
      const sc = Bun.spawn([SCROLLER, "--tap", "hid", "--pid", String(proc.pid), "--x", gx.toFixed(0), "--y", gy.toFixed(0),
        "--mode", scenario === "scroll" ? "drag" : "fling", "--duration", String(DURATION_MS / 1000 - 0.5)], { stdout: "pipe" });
      jobs.push(sc.exited);
    }
    if (!NO_PROBE.has(scenario)) {
      const p = Bun.spawn([PROBE, "--pid", String(proc.pid), "--source", "display", "--roi", roi.map((v) => v.toFixed(1)).join(","),
        "--duration", String(DURATION_MS / 1000 - 1.2), "--warmup", "0.4", "--label", `${variant}/${scenario}`,
        "--out", join(outDir, "probe.json")], { stdout: "inherit", stderr: "inherit" });
      jobs.push(p.exited);
    }
    if (scenario === "idle") {
      await sleep(4000);
      const after = webkitPids();
      const children = [...after].filter((p) => !before.has(p));
      const mem = footprintOf([proc.pid, ...children], join(outDir, "footprint-raw.json"));
      writeFileSync(join(outDir, "memory.json"), JSON.stringify({ appPid: proc.pid, webkitPids: children, ...mem }, null, 2));
    }
    await Promise.all(jobs);
    const timeout = setTimeout(() => proc.kill(), DURATION_MS + 15000);
    await proc.exited;
    clearTimeout(timeout);
  } catch (e) {
    proc.kill();
    writeFileSync(join(outDir, "error.txt"), String(e));
    console.error(`  ${variant}/${scenario}: ${e}`);
  }
  await sleep(600);
}

async function main() {
  if (!existsSync(APP)) throw new Error(`build the app first: ${APP}`);
  for (const variant of variants) {
    for (const scenario of SCENARIOS) {
      if (only.length && !only.includes(scenario)) continue;
      const n = scenario === "idle" ? 1 : reps;
      for (let k = 0; k < n; k++) {
        console.log(`> ${variant}/${scenario} rep${k}`);
        await runOnce(variant, scenario, join(RESULTS, variant, scenario, `rep${k}`));
      }
    }
  }
  if (coldRuns > 0 && (!only.length || only.includes("cold"))) {
    for (let k = 0; k < coldRuns; k++) {
      console.log(`> stock/cold rep${k}`);
      await runOnce("stock", "idle-cold", join(RESULTS, "stock", "cold", `rep${k}`));
    }
  }
}

await main();
