// Controls for attributing hitches: native references measured with the same probe
// settings as the WebView scenarios (display capture, 5.8 s, 0.4 s warm-up).
//   native-ca            Core Animation linear slide, system otherwise idle
//   native-scroll-drag   NSScrollView driven by the same synthetic drag scroll
//   native-scroll-fling  NSScrollView driven by the same synthetic fling + momentum
//   native-ca-under-load Core Animation slide while the WebView app streams (stock, raf-stream)
//   bun scripts/controls.ts [--reps 3] [--only native-ca,native-scroll-drag,native-scroll-fling,native-ca-under-load]
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const APP = join(ROOT, "app/src-tauri/target/release/bundle/macos/s2-webview-motion.app/Contents/MacOS/s2-webview-motion");
const BIN = join(ROOT, "tools/bin");
const OUT = join(ROOT, "results/controls");
const argv = process.argv;
const reps = argv.includes("--reps") ? Number(argv[argv.indexOf("--reps") + 1]) : 3;
const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1]!.split(",") : [];
const want = (n: string) => !only.length || only.includes(n);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function probe(pid: number, label: string, out: string) {
  const p = Bun.spawn([join(BIN, "frameprobe"), "--pid", String(pid), "--source", "display", "--roi", "0,40,560,270",
    "--duration", "5.8", "--warmup", "0.4", "--label", label, "--out", out], { stdout: "inherit", stderr: "inherit" });
  await p.exited;
}

async function native(mode: "ca" | "scroll", scroll: "" | "drag" | "fling", label: string, out: string, top = false) {
  const c = Bun.spawn([join(BIN, "calib"), mode, "8", top ? "top" : "normal"], { stdout: "ignore" });
  await sleep(1200);
  const jobs: Promise<unknown>[] = [probe(c.pid, label, out)];
  if (scroll) {
    const s = Bun.spawn([join(BIN, "scroller"), "--tap", "hid", "--pid", String(c.pid), "--x", "380", "--y", "270",
      "--mode", scroll, "--duration", "6.5"], { stdout: "ignore" });
    jobs.push(s.exited);
  }
  await Promise.all(jobs);
  await c.exited;
}

async function underLoad(label: string, out: string) {
  const dir = join(OUT, "load-app");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const app = Bun.spawn([APP], {
    env: { ...process.env, S2_SCENARIO: "raf-stream", S2_DURATION_MS: "11000", S2_OUT: dir, S2_UNLOCK_FPS: "0" },
    stdout: "ignore", stderr: "ignore",
  });
  while (!existsSync(join(dir, "armed.json"))) await sleep(50);
  await native("ca", "", label, out, true);
  await app.exited;
  rmSync(dir, { recursive: true, force: true });
}

mkdirSync(OUT, { recursive: true });
for (let k = 0; k < reps; k++) {
  if (want("native-ca")) await native("ca", "", `native-ca#${k}`, join(OUT, `native-ca-rep${k}.json`));
  if (want("native-scroll-drag")) await native("scroll", "drag", `native-scroll-drag#${k}`, join(OUT, `native-scroll-drag-rep${k}.json`));
  if (want("native-scroll-fling")) await native("scroll", "fling", `native-scroll-fling#${k}`, join(OUT, `native-scroll-fling-rep${k}.json`));
  if (want("native-ca-under-load")) await underLoad(`native-ca-under-load#${k}`, join(OUT, `native-ca-under-load-rep${k}.json`));
}
