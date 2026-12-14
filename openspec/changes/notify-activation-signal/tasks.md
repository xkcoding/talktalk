# Tasks: notify-activation-signal

Owned paths: `apps/notifier/src/native.rs`, `apps/notifier/Cargo.toml`, `apps/notifier/bundle.sh`, `apps/notifier/owner-check.sh`, `apps/shell/src-tauri/src/notifier/mod.rs` (one `mod activation;` line), `apps/shell/src-tauri/src/notifier/activation.rs` (new). No C4-owned file (`apps/shell/src-tauri/src/main.rs`, `capabilities/default.json`, `tauri.conf.json`, `apps/shell/test/capabilities-csp.test.ts`), no shell TypeScript, no core, protocol or C16 path.

Red-first: every new test is written and run failing against the current code (or failing to compile because the function does not exist yet) before the code that makes it pass. Quote the failure in the PR (AGENTS R11).

Dependencies: C15 `notify-when-shell-closed` archived first. Task 3.6 waits for the `main.rs` registration line, which the C4 follow-up `shell-frame-navigation-badge` adds and which depends on this change (proposal D-Q1). Task 4.1 also waits for the listener and the `notification-activation-ready` emit in `shell-dispatch-and-activation` task 3.2 (proposal D-Q2).

## 1. Helper click opens the marker

- [x] 1.1 Write failing tests in `apps/notifier/src/native.rs` for `activation_target(exe)`: for `<App>.app/Contents/Helpers/Notifier.app/Contents/MacOS/notifier` it returns the app and `<App>.app/Contents/Helpers/Notifier.app/Contents/Resources/notification-activation`, including paths with spaces and Chinese characters, and it returns `None` for every input `enclosing_app` already rejects. Verify: `cargo nextest run --profile ci -p talktalk-notifier activation_target` (fails to compile before 1.2).
- [x] 1.2 Implement design D2: `activation_target`; in `ClickDelegate::received`, for the default action only, open the marker with the enclosing app through `NSWorkspace openURLs:withApplicationAtURL:configuration:completionHandler:` (`activates = true`, `addsToRecentItems = false`, `promptsUserIfNeeded = false`), wait for the completion, call `done`, exit 0 without error and 1 otherwise; other actions open nothing and exit 0. Enable only the features named in D2 in `apps/notifier/Cargo.toml`; every unsafe block carries a `SAFETY` comment. Verify: `cargo nextest run --profile ci -p talktalk-notifier` and `cargo clippy --all-targets --locked -- -D warnings` and `! rg -n "usr/bin/open|userInfo|\.content\(\)|\.notification\(\)" apps/notifier/src/native.rs`.
- [x] 1.3 Keep helper isolation: no token, socket or control-directory access after the change (INV-CLOSED-001). Verify: `TT_REAL_SANDBOX=1 bun test apps/notifier/test/isolation.test.ts` and `! rg -n "tt.sock|owner.sock|@talktalk/protocol" apps/notifier`.

- [x] 1.4 L2. If LaunchServices refuses the marker, open only the enclosing app once with an empty environment, no prompts and no Recent Items entry. Inject a failed open and verify the fallback and exit result. Verify: `cargo nextest run --profile ci -p talktalk-notifier`.

## 2. Marker in the signed helper bundle

- [x] 2.1 Make `check_placement` in `apps/notifier/bundle.sh` and `owner-check.sh` require the nested marker as a regular empty file; run `--check` on the current build and record that it fails because the marker is missing. Verify: `bash apps/notifier/bundle.sh --check` (exits non-zero before 2.2).
- [x] 2.2 Install the empty marker in `stage_helper` before `sign_bundle` (design D3) and rebuild. Verify: `bash apps/notifier/bundle.sh` and `bash apps/notifier/bundle.sh --check` and `bash apps/notifier/owner-check.sh --status`.

## 3. Host recognition and emission

- [x] 3.1 Write failing unit tests in `apps/shell/src-tauri/src/notifier/activation.rs` for `marker_path(exe)` and `is_marker(url, marker)` (design D5). `marker_path(exe)` cases: a valid bundle path; the inputs `helper_path` rejects; not in a bundle → `None`. `is_marker` accepts the exact `file` URL, including percent-encoded spaces and Chinese. It rejects `http`, a custom scheme, a non-local host, a query, a fragment, a sibling file, a parent directory and the marker of another `*.app`. Verify: `cargo nextest run --profile ci -p talktalk-shell notifier::activation::recognise` (fails to compile before 3.3).
- [x] 3.2 Write failing unit tests for the pending/ready state machine `Activation::decide` (design D6, proposal D-Q2) with a recording effect sink:
  - (a) warm click → 1 signal.
  - (b) cold click → 0 signals before readiness, then exactly 1 when `notification-activation-ready` arrives, so nothing is dropped.
  - (c) two clicks before readiness → 1 signal at readiness, with at most one pending activation held.
  - (d) readiness never received → 0 signals however many clicks, and the window is still brought forward per click.
  - (e) two clicks after readiness → 2 signals.
  - (f) readiness twice without a click → 0 signals, and readiness repeated after the pending one was emitted → no second signal.
  - (g) page-load start clears readiness, so a later click waits for the new readiness → 1 signal.
  - (h) `Reopen` and unrecognised URLs → 0 signals and 0 window calls.
  - (i) every signal has payload `()` and target `main`.
  Verify: `cargo nextest run --profile ci -p talktalk-shell notifier::activation::state` (fails to compile before 3.3).
- [x] 3.3 Implement `marker_path`, `is_marker`, `Activation::decide` and the canonicalising wrapper (fails closed on any `canonicalize` error), plus a wrapper test against a fixture bundle in a temporary directory: a symlinked path to the marker is accepted, and another file in the same directory is rejected. Verify: `cargo nextest run --profile ci -p talktalk-shell notifier::activation` (3.1 and 3.2 now pass).
- [x] 3.4 Implement `register(builder)` (design D4): plugin `notification-activation` with no commands; `setup` manages the state, derives the marker, and listens to `notification-activation-ready` with `listen_any`; `on_event` handles only `RunEvent::Opened`; `on_page_load` clears readiness on `Started` for `main`; effects (`emit_to("main", "notification-activated", ())`, `unminimize`, `show`, `set_focus`) run after the lock is released. Declare `mod activation;` in `notifier/mod.rs`. Verify: `cargo nextest run --profile ci -p talktalk-shell notifier::` and `cargo clippy --all-targets --locked -- -D warnings` and `! rg -n "crate::channel|channel_command|channel_connect" apps/shell/src-tauri/src/notifier/activation.rs`.
- [x] 3.5 Compiled-ACL guard (design D7): a test resolves `plugin:event|listen` through `crate::app_context()` and asserts access for (`main`, `main`) and none for (`other`, `other`) and (`main`, `secondary`). This is a regression guard: it passes on the current capability file and must fail if another webview is added to the capability; show this in the PR by running it once against a temporary local edit that adds a second webview label, without committing the edit. Verify: `cargo nextest run --profile ci -p talktalk-shell notifier::activation::acl`.
- [ ] 3.6 Wire the plugin once the C4 follow-up `shell-frame-navigation-badge` (proposal D-Q1) adds `let builder = notifier::activation::register(builder);` before `builder.run` in `main.rs`; this change does not edit `main.rs`. Verify: `rg -n "notifier::activation::register\(builder\)" apps/shell/src-tauri/src/main.rs` and `cargo nextest run --profile ci -p talktalk-shell`.

- [x] 3.7 L4. Allocate distinct marker fixture directories even when a previous directory for this PID exists. Clean up on drop, including early returns, and test both properties. Verify: `cargo nextest run --profile ci -p talktalk-shell notifier::activation`.

## 4. Owner click check (folded into C15 task 1.2)

- [ ] 4.1 manual: On a bundle built after 2.2, 3.6 and `shell-dispatch-and-activation` task 3.2 (listener plus readiness emit), follow the C15 [click checklist](../notify-when-shell-closed/README.md#12--click-to-relaunch) including its read-only registration check, then: (a) with the shell closed and at least two open items, click a banner — the app opens on 等你处理 with the oldest open item selected, no item changes, and `pgrep -f Notifier.app` prints nothing; (b) with the shell running and minimised behind another app, click a banner — the window comes forward with the same result; (c) click the Dock tile and open the app from Finder — neither changes the destination or selection; (d) Apple menu → Recent Items lists no `notification-activation`. Record the outcome in C15 `design.md` D6 ("the shell can tell the activation came from a notification") and tick C15 task 1.2. If (a) or (b) shows no navigation while (c) behaves normally, stop and report for the fallback in design Risks.

## 5. Gates

- [x] 5.1 Final gates. Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0.
