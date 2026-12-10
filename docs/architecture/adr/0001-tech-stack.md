# ADR 0001 — Tech stack and frameworks

- **Status:** Accepted (owner decision 2026-12-09: option A; chrome motion limited to compositor CSS/WAAPI)
- **Date:** 2026-12-09
- **Deciders:** the owner (sign-off), Claude (lead)
- **Serves:** vision P3, P4, P6, P8, P9; D-003, D-009, D-010, D-011
- **Evidence:** `spikes/s1-core-runtime/REPORT.md`, `spikes/s2-webview-motion/REPORT.md`, `docs/research/README.md` (Tech stack)

## 1. Context

talktalk needs:
- a **headless core** that outlives the UI (desktop now, IM gateways later), owns state, drives four coding agents (Codex, Claude Code, agy, omp), schedules jobs, and calls decision models;
- a **desktop shell** for an agent workbench: multi-Bot and group conversations, streaming Markdown, tool timelines, approval cards, lane boards, diffs, an embedded terminal, keyboard-first control;
- **Apple-level motion** (P9) on macOS arm64 only (D-010);
- quality enforced by types, lint, CI, and explicit state machines (P8), not by human code review.

Electron is rejected (D-003). There is no language preference (D-011).

## 2. Evidence summary

**Agent integration by core language**

| Integration | TypeScript | Rust | Go | Swift |
|---|---|---|---|---|
| ACP (agy, omp) | official SDK 2.x | official crate 5.x (4 breaking majors in 5 months) | community / hand-written | stale community / hand-written |
| Codex app-server (experimental) | generated (`codex app-server generate-ts`) | generated from JSON schema | hand-written | hand-written |
| Claude Code | official Agent SDK (approval callbacks, hooks, in-process MCP) | `--permission-prompt-tool` MCP route, undocumented control protocol, or Node sidecar | same as Rust | same as Rust |

Every surveyed client (Orca, T3Code, multica) keeps per-agent dialect code; the language changes the plumbing, not the dialect work.

**Spike S1 (PASS)** — a compiled Bun binary, ad-hoc signed inside an `.app`, drove all four agents with first-party libraries: start, stream, per-request approval deny/allow, resume (Claude, Codex), cancel (agy, omp); Keychain via `bun:ffi`. Binary ≈90 MB; core ≈49 MB RSS / 27 MB footprint idle, ≈56 MB / 30 MB with three sessions. Hardened runtime requires JIT entitlements (crash without them).

**Spike S2 (fails the absolute criterion; native fails it too)** — on the ProMotion display, measured against native AppKit with the same probe:
- CSS/WAAPI `transform`/`opacity` during streaming: 117–120 fps, **parity with native Core Animation**.
- Drag scrolling: 110–112 fps vs native 114–118 fps (near native).
- Anything on the web main thread (rAF, streaming text, JS autoscroll, Motion springs incl. `x`): ≤ 60 fps — WKWebView's 60 fps cap is on in macOS 26.7.3.
- Momentum scroll: ≈52 fps with synthetic events vs native ≈92 — inconclusive (real-trackpad check not done).
- Scroll anchoring: 0 px drift (virtualizer-driven). Cold start 1.8 s unoptimized; idle footprint 178 MiB.
- Option B would keep the transcript in WKWebView, so it fixes none of the failing items; it only adds 120 Hz JS/physics motion to native chrome.

## 3. Options

| Option | Core | Shell / UI | Strength | Main risk |
|---|---|---|---|---|
| **A (chosen)** | TypeScript on Bun (compiled, LaunchAgent) | Tauri 2 + React | First-party libraries for all four agents; one language; largest component ecosystem | Chrome motion limited to compositor CSS/WAAPI; transcript main-thread work must be kept light |
| B | TypeScript on Bun | SwiftUI/AppKit chrome + WKWebView transcript/diff | 120 Hz physics motion in chrome | Two UI stacks and design systems; transcript limits unchanged |
| C | Rust | Tauri 2 + React | Smallest footprint | Claude Code integration degraded; ACP crate churn |
| D | Any | Pure SwiftUI/AppKit | Highest motion ceiling, native transcript | No mature diff / streaming Markdown; most custom work |

## 4. Decision

**Core: TypeScript (strict) on Bun, compiled to a single binary, run as a per-user LaunchAgent.**
- Signed with hardened runtime plus `com.apple.security.cs.allow-jit` only (spike S3); the Tauri shell gets no JIT. The core is placed in the bundle via `bundle.macOS.files` (never `externalBin`, which Tauri re-signs with the app's entitlements) and signed before the app.
- Launch mechanism (owner decision 2026-12-09, amended after S3): **no Team ID during development and validation** (no other users yet; the Apple Developer Program has low return now). Without a Team ID an `SMAppService` agent fails to launch after every core rebuild (launch constraint), so the core runs as a classic user LaunchAgent: a plist with an absolute `Program` loaded with `launchctl bootstrap gui/$UID` (and `kickstart -k` after rebuilds), `ProcessType = Standard` (Background throttles 2–4×), separate dev bundle id. Switch to `SMAppService` + a Team ID identity when the app is distributed (at the latest with the Kiln rename after the MVP, vision D-015). Spike S3b (PASS): a plist in `~/Library/LaunchAgents` with an absolute `Program` keeps launching after every rebuild and re-sign, ad hoc or self-signed, with no launch constraint and no approval; macOS posts an advisory "can run in the background" notification when the plist is new or its timestamp changes. Recipe: `Program` points at `<App>.app/Contents/MacOS/talktalk-core`; write the plist only when its bytes change; update = atomic replace + `launchctl kickstart -k`; uninstall = `bootout` + remove the plist (the BTM record remains); the shell re-points the plist only if the app moved. Login-time start is untested.
- Keychain in development: one persistent self-signed code-signing identity kept in a dedicated keychain file (not the login keychain); ad-hoc signing loses Keychain item access on every rebuild.
- Agents: Claude Agent SDK; Codex app-server with types generated from a pinned schema (CI fails on drift); ACP SDK for agy and omp; one adapter per agent behind a capability-declaring interface. Each adapter declares its **approval coverage** (e.g. omp does not gate new-file writes) and its **config-isolation policy** (e.g. Codex loads the user's `~/.codex` hooks and MCP servers).
- State: SQLite (`bun:sqlite`); event + projection + receipt + outbox in one transaction; lane and approval lifecycles as explicit state machines.
- Secrets: macOS Keychain via `bun:ffi` to Security.framework.
- Transport to clients (amended 2026-12-10, architecture review Q17): owner Unix socket in the app data directory (0600, peer-UID check, token); the WebView reaches it through Tauri IPC → Rust host. No loopback TCP/WebSocket port, so nothing is reachable from sandboxed lanes; lanes talk to a separate lane-helper socket (docs/architecture/overview.md). Proxy and PATH are explicit core settings (a LaunchAgent inherits neither).

**Shell: Tauri 2 + React 19 + TypeScript strict + Vite + Tailwind v4**, **HeroUI v3** (React Aria Components; chosen by the owner 2026-12-09 over Ant Design and the custom shadcn-on-Base-UI components, see ADR 0002), Streamdown, @pierre/diffs, xterm.js (ghostty-web as alternate), CodeMirror 6, TanStack Virtual, XState, sonner.
- HeroUI is pinned (3.2.8 at decision time: 3.2.9 depended on an unpublished styles package). Its React Aria peer dependencies are listed explicitly.
- HeroUI's Disclosure/Accordion animate `height` via CSS. Under M2 this is acceptable for static content only; containers whose content may still be streaming (e.g. a trace) use a transform/clip-path variant.

**Motion and rendering conventions (binding):**
- M1. All UI motion uses CSS transitions/animations or WAAPI on `transform` and `opacity` only. No JS-driven animation (no per-frame JS, no Motion springs). Springs are expressed as `linear()` easing curves generated from motion tokens.
  - **M1-E1 (exception, owner-approved 2026-12-09): icon morphs via morphicons.** JS-driven morphing is allowed only for icon elements, must settle within 400 ms, must take spring parameters from motion tokens, and must follow the OS reduced-motion setting. It is accepted that these run at ≤ 60 fps in WKWebView. Enforced by the design `tokens:check` (settle time) and `lint` (no spring literals, no presets, `morphTo` must use token springs); the same rules apply to product code.
- M2. Never animate layout properties (height, width, top, left) of live content; use transform/clip techniques.
- M3. Markdown parsing and syntax highlighting run off the main thread or incrementally; streaming must not produce main-thread frames over 50 ms.
- M4. Long lists are virtualized with dynamic measurement; scroll anchoring lives in the virtualizer.
- M5. Every translate/scale animation respects `prefers-reduced-motion`.

## 5. Spikes (completed)

**S1 — Core runtime and agent integration: PASS.** See `spikes/s1-core-runtime/REPORT.md`.

**S2 — WKWebView motion and transcript.** See `spikes/s2-webview-motion/REPORT.md`. The original absolute criterion ("120 Hz, no frame over 16.7 ms") is superseded: native AppKit fails it under the same method. **Revised criterion for future checks:** fps ≥ 95% of a native baseline measured the same way in the same session, and intervals over 16.7 ms ≤ 1.5× native; momentum scroll and main-thread-driven updates are tracked separately.

## 6. Consequences

- Positive: first-party agent SDKs; one language across core and UI; schema-generated agent protocol types checkable in CI; compositor motion at native parity.
- Negative: ≈90 MB Bun binary; Codex app-server is experimental and will change; physics-driven, interruptible chrome motion is not available (owner accepted); ad-hoc signing changes identity per build, so Keychain prompts are expected until a Developer ID (step 09).
- Open risks:
  - R1. Momentum (inertial) scrolling in WKWebView is unverified with a real trackpad; synthetic input measured ≈52 fps. Re-check at step 06 with a working trackpad. If it is ~60 Hz, it limits the transcript under A and B alike; only option D would address it.
  - R2. Claude Agent SDK cannot locate its bundled CLI inside the compiled binary; the core uses the installed `claude` (version skew risk).
  - R3. LaunchAgent environment (PATH, proxy) untested.
- Follow-ups: dev conventions (lint, format, type-check, test) and CI in `AGENTS.md` §5; agent hooks and the shared guard script; ADR 0002 (design workflow and tooling).
