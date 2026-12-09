# Spike S2 — WKWebView motion in a stock Tauri 2 window

- **Date:** 2026-12-09
- **Serves:** ADR 0001 §5 S2; vision P9 (Apple-level motion)
- **Pass criterion (ADR 0001):** native scroll and compositor animations at 120 Hz with no frame over 16.7 ms during streaming. A private-API dependency does not count as a pass.

## 1. Verdict

**S2 fails as written.** But native AppKit also fails the absolute criterion when measured the same way, and the failing parts live in the transcript surface, which stays a WKWebView in option B too.

| Area | Result (stock, public API only) | Native AppKit, same method | Meets 120 Hz? |
|---|---|---|---|
| Compositor animations (CSS / WAAPI `transform`, `opacity`) during streaming | 116.6–119.7 fps; 0–4 intervals > 16.7 ms per 5.8 s | Core Animation under the same load: 115.0–118.7 fps; 1–2 | **Yes, at parity with native** |
| Native scroll, trackpad drag, during streaming | 110.2–112.4 fps; 4–5 intervals > 16.7 ms | NSScrollView: 113.9–117.8 fps; 2–3 | **Near native** (~5% fewer frames, ~2× long intervals) |
| Momentum scroll (synthetic fling) | ~52 fps while moving | ~92 fps while moving | **No**, but inconclusive (synthetic momentum, §6.4) |
| Web main-thread driven (rAF, streaming text, JS autoscroll, Motion springs) | ~50–60 fps | n/a | **No** — the 60 fps cap is on in macOS 26.7.3 |

B keeps the transcript and diff in a WKWebView, so B fixes none of the failing items (momentum, streaming-text cadence, JS autoscroll). B buys 120 Hz only for the **native chrome**. Recommendation in §8; the owner decides.

## 2. Environment

| Item | Value |
|---|---|
| Machine | MacBook Pro, Apple M2 Pro, 32 GB; macOS 26.7.3 (25G342); WebKit 21624.5.1.11.3 |
| Built-in display | Liquid Retina XDR, ProMotion (`maximumFramesPerSecond = 120`, 8.33 ms), main display; all runs here. External DS27NB (60 Hz) unused |
| Shell | Tauri 2.12.7 / wry 0.57.4, release `.app` (2.13 needs rustc 1.92; Homebrew has 1.91.1) |
| Frontend | React 19.3.1, TanStack Virtual 3.14.32, Streamdown 2.8.2 + @streamdown/code 2.0.1 (Shiki), Motion 15.0.2, Tailwind 4.3.5, Vite 8.4.2 |
| Toolchain | rustc 1.91.1, Bun 1.4.4, Swift (Command Line Tools only) |

**Deviation:** Xcode is not installed, so `xctrace`/Instruments were unavailable. Frame timing comes from a public-API probe calibrated against native references (§3.1).

## 3. Method

### 3.1 Frame probe
`tools/frameprobe.swift` captures a display region with ScreenCaptureKit at up to 240 fps, hashes each frame, and records presentation timestamps of changed frames (vsync-aligned, 8.33 ms multiples). Test animations are linear and scrolls constant-speed, so a missing distinct frame is a dropped frame. Windows of 5.8 s after 0.4 s warm-up; reports fps, median/p99/max interval, intervals > 12.5 ms and > 16.7 ms.

**Calibration** (`tools/calib.swift`, `results/calib/`, `results/controls/`):

| Native reference | fps | intervals > 16.7 ms |
|---|---|---|
| CADisplayLink capped at 60 fps | 59.7–59.9 | — |
| Core Animation linear slide, idle, 3 runs | 116.7 / 119.0 / 119.2 | 1 / 0 / 2 |
| Same, while the WebView app streams | 116.2 / 115.0 / 118.7 | 2 / 1 / 2 |
| NSScrollView + synthetic trackpad drag | 117.8 / 115.5 / 113.9 | 3 / 3 / 2 |

Native Core Animation and scrolling also show 0–3 intervals > 16.7 ms per 5.8 s, so a zero-tolerance criterion cannot be verified with this method; every WebView number is compared with a native control.

### 3.2 App and workload
Stock Tauri 2 window (1400×860, always-on-top, unfocused, no private APIs). Transcript of 1,200 messages, virtualized (TanStack Virtual, dynamic measurement, overscan 6): user bubbles, Streamdown Markdown with Shiki code, GFM tables, collapsible tool groups, approval cards. Three streams at 35/45/58 tokens/s (137 total), coalesced per rAF; a side panel shows live tails so text repaints even when scrolled into history. A 380×220 "motion lab" holds the animation under test. Autoscroll via ResizeObserver writing `scrollTop` before paint.

### 3.3 Scenarios (`scripts/run.ts`, 3 reps each)
rAF idle/streaming; drag scroll with real CGEvent scroll-wheel events (trackpad phases, 240 Hz, 1,500 px/s) during streaming; synthetic momentum fling; CSS and WAAPI `transform`/`opacity` loops during streaming; Motion spring on `width`/`height` and on `x`; autoscroll; scroll anchoring (§5); idle memory and cold start; all repeated with WebKit's private `PreferPageRenderingUpdatesNear60FPSEnabled` flipped off (non-pass).

## 4. Results

Raw: `results/<variant>/<scenario>/rep<k>/*.json`; aggregates: `results/summary.md`.

### 4.1 Pass path (stock, public API)

| # | Measurement | fps per rep | median / p99 / max (ms) | > 16.7 ms per rep | Native reference |
|---|---|---|---|---|---|
| 1 | rAF idle | 60.7 / 61.8 / 60.0 | — | — | — |
| 1 | rAF streaming | 58.9 / 58.8 / 58.9 | 17 / 19 / 103 | — | — |
| 2 | Drag scroll, streaming | 112.1 / 110.2 / 112.4 | 8.3 / 16.7 / 33.3 | 4 / 5 / 4 | 117.8 / 115.5 / 113.9; 3 / 3 / 2 |
| 2b | Momentum, synthetic | ~52 in motion | 16.7 / 41.7 | 89–104 | 91–94 in motion |
| 3 | CSS transform/opacity | 118.5 / 117.0 / 119.3 | 8.3 / 16.7 / 33.3 | 1 / 4 / 0 | CA same load: 116.2 / 115.0 / 118.7; 2 / 1 / 2 |
| 3 | WAAPI transform/opacity | 116.6 / 119.0 / 119.7 | 8.3 / 16.7 / 25.0 | 0 / 1 / 0 | same |
| 4 | Motion spring `width`/`height` | 55.3 / 55.3 / 56.1 | 16.7 / 58.3 / 66.7 | 62 / 57 / 85 | — |
| 4 | Motion spring `x` | 51.4 / 50.8 / 49.5 | 16.7 / 183 / 196 | 35 / 46 / 50 | — |
| — | Autoscroll (JS `scrollTop`) | 48.4 / 56.4 / 48.8 | 16.7 / 50.0 / 66.7 | 83 / 80 / 82 | — |
| — | Streaming text at bottom | 52.8 / 50.8 / 50.9 | 16.7 / 50.0 / 58.3 | 65 / 69 / 62 | — |
| 5 | Scroll anchoring | **PASS** 18/18, max drift 0 px | | | |
| 6 | Cold start | median **1.80 s** (1.78–1.88), unoptimized | | | |
| 6 | Idle memory | **178.3 MiB** footprint (WebContent 126.3, app 31.2, GPU 15.0, Networking 5.8) | | | |

App bundle 11 MB; binary 10.2 MiB.

### 4.2 Non-pass: 60 fps preference flipped off
The preference exists and is on by default on macOS 26.7.3 (the plugin's "removed in macOS 26" claim is false here). Unlocked: rAF 119.5; Motion 84–105; autoscroll 62–72; streaming text 63–116; drag scroll no better (80–108, more long frames); momentum unchanged; CSS/WAAPI unchanged. The main thread becomes the limit (Streamdown/Shiki parsing, React commits).

## 5. Scroll anchoring
Expand/collapse a mounted tool group entirely above the viewport while streaming, sampling the first fully visible row for 20 frames: **0 px drift in all trials** (both variants). WKWebView has no CSS scroll anchoring (`overflow-anchor` unsupported); TanStack Virtual corrects `scrollTop` before paint. Not covered: anchoring during an active backward scroll gesture; groups virtualized out of the DOM.

## 6. Where WKWebView jank comes from
1. The 60 fps rendering-update cap is real: rAF, streaming DOM/text, JS autoscroll, and Motion springs (including `x`) run ≤ 60 Hz. Only compositor-handed CSS/WAAPI `transform`/`opacity` reach 120 Hz on public API.
2. Compositor animations are decoupled from the busy main thread (117–120 fps despite ~100 ms main-thread frames).
3. Scrolling runs on WebKit's scrolling thread: near native but ~2× long intervals.
4. Momentum is the weakest and least certain point: WebKit's `MomentumEventDispatcher` seeds from real device acceleration; synthetic events likely lack it. **Needs a real trackpad check.**
5. Main-thread long frames (2–3 per 7 s, ~100 ms) whenever streaming rows are mounted — likely Streamdown re-parse + Shiki + row mounts.
6. Anchoring must live in the virtualizer.

## 7. Pass / fail per criterion

| ADR 0001 S2 item | Result |
|---|---|
| 1. 1,000+ message transcript, 3 streams | Built (1,200+, 137 tok/s) |
| 2a. Native scroll 120 Hz, no frame > 16.7 ms | **Fail as written** (4–5/run); near native (2–3/run). Momentum: fail / inconclusive |
| 2b. Compositor animation 120 Hz, no frame > 16.7 ms | **Fail as written** (CSS 1/4/0, WAAPI 0/1/0); **parity with native** (2/1/2) |
| 2c. Autoscroll recorded | 48–56 fps |
| 2d. Private flag effect recorded | §4.2 |
| 3. Scroll anchoring | **Pass** |
| 4. Cold start / idle memory | 1.80 s; 178 MiB |

## 8. Recommendation for ADR 0001
1. Read results relative to native; the absolute criterion fails for native AppKit too.
2. Falling back to B does not fix the failing items (transcript stays WKWebView). B adds 120 Hz JS/spring/gesture motion in the chrome only.
3. If the owner accepts "chrome motion = CSS/WAAPI `transform`/`opacity` only", **keep option A** with conventions: no JS-driven animation (express springs as CSS/WAAPI with `linear()` easing); virtualize with dynamic measurement and keep anchoring in the virtualizer; move Markdown/Shiki work off the critical path.
4. Choose B if interruptible, physics-driven chrome motion (drag-to-reorder, spring sheets, gesture panels) is essential to P9.
5. Before signing: run the manual trackpad momentum check (§9).

## 9. Open items
- **Manual momentum check:** `bun scripts/run.ts --variant stock --reps 2 --only scroll-fling --cold 0 --manual-scroll`, then fling the real trackpad over the transcript ~18 s per run. Native comparison: `./tools/bin/calib scroll 25 & ./tools/bin/frameprobe --pid $! --source display --roi 0,40,560,270 --duration 20 --out results/controls/native-manual-fling.json`.
- No Instruments: long intervals cannot be attributed to app vs WindowServer vs capture; native controls bound the effect.
- Window was always-on-top and unfocused; a focused key window was not measured.
- Cold start unoptimized (1.1 MB unsplit chunk).

## 10. Proposed rule changes (owner decides)
- Restate the S2 criterion relative to a native baseline measured the same way in the same session (e.g. fps ≥ 95% of native; intervals > 16.7 ms ≤ 1.5× native), with separate criteria for momentum scroll and JS-driven motion.
- LESSONS candidate: check `xcode-select -p` before planning Instruments measurements.
