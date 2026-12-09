# Spike S2 — WKWebView motion in a stock Tauri 2 window

Answers ADR 0001 §5 S2. The findings are in `REPORT.md`. Spike code only: nothing here is product code.

## Layout

| Path | What |
|---|---|
| `app/` | Tauri 2 + React 19 + TypeScript app: a virtualized 1,200-message transcript (Streamdown + Shiki, tables, tool groups, approval cards), 3 token streams, a motion lab, and live lane tails |
| `app/src-tauri/src/main.rs` | Shell; one scenario per launch, picked by env vars; `S2_UNLOCK_FPS=1` is the non-pass private-preference variant |
| `tools/frameprobe.swift` | External frame-cadence probe (ScreenCaptureKit, public API): counts distinct on-screen frames in a region and their vsync-quantized intervals |
| `tools/scroller.swift` | Synthetic trackpad scroll (continuous, phased CGEvents) at 240 Hz (`drag`), or a swipe plus momentum events (`fling`) |
| `tools/calib.swift` | Native AppKit/Core Animation reference window used to validate the probe and scroller |
| `tools/screens.swift` | Prints each display's max refresh rate |
| `scripts/run.ts` | Orchestrates every scenario: launch, probe, scroll, memory, quit |
| `scripts/summarize.ts` | Aggregates `results/` into `results/summary.{md,json}` |
| `results/` | Raw JSON per scenario/rep, calibration runs, summary |

## Prerequisites

- macOS on Apple silicon with a ProMotion built-in display set as the main display (`swift tools/screens.swift` should print `maxFPS=120` for it).
- rustc ≥ 1.91 with `cargo-tauri` 2.x, Bun ≥ 1.3, Command Line Tools (Swift). Xcode/Instruments are **not** needed.
- The terminal running the scripts needs **Screen Recording** (for the probe) and **Accessibility** (for the scroller) permission.
- The scroller posts HID-level scroll events at the window's location. That moves the cursor during `scroll*` runs; the scroller puts it back afterwards. Don't touch the mouse during those runs.

## Rerun

```sh
cd spikes/s2-webview-motion

# 1. measurement tools
mkdir -p tools/bin
swiftc -O -parse-as-library tools/frameprobe.swift -o tools/bin/frameprobe
swiftc -O tools/scroller.swift -o tools/bin/scroller
swiftc -O tools/calib.swift -o tools/bin/calib

# 2. app (release .app bundle)
cd app && bun install && cargo tauri build --bundles app && cd ..

# 3. probe calibration against native references (expect ca≈120, link60≈60, native scroll≈120)
./tools/bin/calib ca 5 & sleep 1; ./tools/bin/frameprobe --pid $! --source display --roi 0,40,600,280 --duration 3 --out results/calib/ca.json; wait

# 4. all scenarios, stock and unlocked variants, 3 reps each, 5 cold starts (about 15 min; one window at a time, always on top, not focused)
bun scripts/run.ts --variant both --reps 3 --cold 5
bun scripts/summarize.ts
```

Run a subset with `--only scroll,css --variant stock --reps 1 --cold 0`.

Toolchain note: Tauri 2.13 requires rustc 1.92. With Homebrew rustc 1.91.1 the MSRV-aware resolver (`rust-version = "1.91"`, `resolver = "3"`) selects tauri 2.12.7, so `@tauri-apps/api` is pinned to 2.12.5 to keep the minor versions aligned.
