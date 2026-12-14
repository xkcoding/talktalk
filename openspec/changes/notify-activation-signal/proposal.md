# Proposal: notify-activation-signal (follow-up to C15 `notify-when-shell-closed`)

Stage: 06 (build). Owner change: C15 `notify-when-shell-closed` (merged as PR #36, not yet archived; capability `closed-shell-notifications`). Consumers: `shell-dispatch-and-activation` (the shell listener, its design D4) and C16 `slice1-closed-loop-e2e` (task 8.1 uses a shim; the real click is C15's deferred manual task 1.2). Owner decision 2026-12-14: the shell listens for a payload-less Tauri event `notification-activated`; the native code that emits it belongs to a C15 follow-up. This is that follow-up.

## Why

A banner click today cannot be told apart from any other open. macOS relaunches the nested helper. The helper's delegate runs `/usr/bin/open <App>.app` with an empty environment and exits (`apps/notifier/src/native.rs`, `ClickDelegate::received`). C15 design D6 records the consequence: "The current absolute-path open passes no notification marker, so the shell cannot distinguish it from an ordinary open." The shell's Rust host has no run-event hook. `apps/shell/src-tauri/src/main.rs` calls `builder.run(app_context())` and registers only commands plus C6's `daemon::register`. Nothing emits `notification-activated`, so C15's "Click behavior" ("showing the needs-you queue with the oldest open item selected") cannot hold for a real click. C15 task 1.2 stays deferred with that gap open.

Impact if not fixed: a real click opens the app on its default destination with nothing selected (`shell-dispatch-and-activation` design risks). The owner then has to find the item that needs them, against vision P1 and P9. C16 8.1 passes only through its shim.

## Vision sections served

U2 (a decision reaches the owner once, in context: the click lands on the queue), P1 (no hunting for what needs attention), P9 (the system decides where to land; the click brings the window forward), P3 (the signal decides nothing; every answer stays an owner action).

## Current workflow and evidence

- Helper click path: `native.rs` `listen()` installs `ClickDelegate` on a bare LaunchServices launch, `received()` opens the enclosing app only for `UNNotificationDefaultActionIdentifier`, and `enclosing_app()` accepts only `<App>.app/Contents/Helpers/Notifier.app/Contents/MacOS/notifier` (test `click_target_is_the_enclosing_app_only`).
- Shell host: one window with the default label `main` (`apps/shell/src-tauri/tauri.conf.json`, no `label`). Capability `default` applies to `"webviews": ["main"]` and includes `core:default`. `core:event` defaults to `allow-listen`, `allow-unlisten`, `allow-emit` and `allow-emit-to` (`apps/shell/src-tauri/gen/schemas/acl-manifests.json`). The host already pushes events with `app.emit_to("main", "daemon-banner", …)` (`src-tauri/src/daemon/host.rs:93`).
- Tauri 2.13.0 and tao 0.38.0 (`Cargo.lock`). tao's app delegate maps `application:openURLs:` to `RunEvent::Opened { urls }` and `applicationShouldHandleReopen:` to `RunEvent::Reopen` (`tao-0.38.0/src/platform_impl/macos/app_delegate.rs:83-92,153-158`). Plugins are initialised in `Builder::build` and receive every run event (`tauri-2.13.0/src/app.rs:2809,3027-3031`). An event emitted to a webview with no registered JavaScript listener is dropped (`tauri-2.13.0/src/event/listener.rs:313-345`).

## What Changes

- **Helper click opens a marker, not just the app.** For the default action only, the helper asks LaunchServices (`NSWorkspace openURLs:withApplicationAtURL:configuration:completionHandler:`) to open a fixed, empty marker file inside its own signed bundle, `Contents/Helpers/Notifier.app/Contents/Resources/notification-activation`, with the enclosing main app. It sets `activates = true`, `addsToRecentItems = false` and `promptsUserIfNeeded = false`, waits for completion and exits. It still reads nothing from the notification beyond the action identifier.
- **Bundle carries the marker.** `apps/notifier/bundle.sh` installs the marker into the helper before signing. `--check` and `owner-check.sh` fail without it.
- **Shell host recognises the marker and emits the signal.** A new module `apps/shell/src-tauri/src/notifier/activation.rs` exposes `register(builder)`, an internal Tauri plugin with no commands. On `RunEvent::Opened` whose file URL canonicalises to the marker inside this app's own bundle, it brings the main window forward. It emits `notification-activated` with no payload to `main` exactly once. If the main webview has not yet signalled readiness since its page load started, it holds one pending activation. Several activations before readiness merge into that one pending activation. It ignores `RunEvent::Reopen`, every other URL and ordinary launches.
- **Readiness handshake.** The host treats the payload-less event `notification-activation-ready`, emitted by the main webview after its `notification-activated` listener is registered, as readiness. A page load start in `main` clears readiness. The emitting line belongs to `shell-dispatch-and-activation` task 3.2 (D-Q2).

## Capabilities

### New Capabilities
None.

### Modified Capabilities
- `closed-shell-notifications` (delta against C15's `openspec/changes/notify-when-shell-closed/specs/closed-shell-notifications/spec.md`; C15 must be archived first): MODIFIED "Click behavior"; ADDED "Notification activation recognition", "Notification activation signal" and "Critical errors of notification activation".

## Impact

- Code: `apps/notifier/src/native.rs`, `apps/notifier/Cargo.toml` (enable features `NSWorkspace`, `NSRunningApplication`, `block2` of the already pinned `objc2-app-kit 0.3.2`, and `NSURL`, `NSArray` of `objc2-foundation 0.3.2`; no new crate), `apps/notifier/bundle.sh`, `apps/notifier/owner-check.sh`, `apps/shell/src-tauri/src/notifier/{mod.rs,activation.rs}`.
- Not in this change: the one registration line in `apps/shell/src-tauri/src/main.rs` (C4-owned, D-Q1) and the shell listener and readiness emit (`shell-dispatch-and-activation`, D-Q2).
- No protocol, core, store or capability-file change. No new IPC command.

## Scope and non-goals

In scope: the helper's click action, the marker in the helper bundle, the host's recognition, buffering and emission, and their Rust unit tests. The owner's click check is folded into C15 task 1.2.

Non-goals: per-item deep links (the helper holds no state, C15 D8); a URL scheme or `tauri-plugin-deep-link` (system-wide handler, rejected in C15 D6); `tauri-plugin-single-instance`; any shell navigation or selection logic (`shell-dispatch-and-activation`); any edit to C4-owned files (`main.rs`, `capabilities/default.json`, `tauri.conf.json`, `apps/shell/test/capabilities-csp.test.ts`); owner-approved external checks (not in Slice 1); any C16 path.

## Guardrails and human review points

- Navigation only. The activation module has no owner-channel access, sends no command and changes no item. The shell side sends no command either (`shell-dispatch-and-activation` "Notification activation").
- Ordinary opens are unchanged. A Dock click, a Finder open, `open <App>.app` and a cold launch without the marker produce no signal.
- Owner review point: click check in C15 1.2 (shell closed, shell running and minimised, Dock click control, Recent Items).

## Success criteria

- `cargo nextest run --profile ci -p talktalk-notifier` and `cargo nextest run --profile ci -p talktalk-shell notifier::` pass with new tests covering: the marker path derivation; URL recognition, which rejects other schemes, hosts, queries, fragments, other paths and other bundle copies; the state machine (warm: one emit; cold: one emit at readiness; two activations before readiness: one emit; repeated readiness: no second emit; reload clears readiness; Reopen: no emit); a null payload; and a compiled ACL that lets only `main` register event listeners.
- On a built bundle (manual, C15 1.2): one click with the shell closed and one with it running and minimised each bring the window forward on 等你处理 with the oldest open item selected and nothing changed. No `Notifier.app` process remains. A Dock click does not navigate, and Recent Items lists no marker.

## Security considerations

- **No payload.** The host emits `()` (JSON `null`); the shell ignores any payload. The helper reads only the response's action identifier, never the notification's identifier, title, body or `userInfo`, so no content reaches the open request.
- **Only the main webview receives it.** The host emits with `emit_to("main", …)`. Tauri delivers a JavaScript event only to webviews with a registered listener (`listener.rs:313-345`). A listener registered with target `Any` matches every `emit_to` filter (`match_any_or_filter`, `listener.rs:360-365`). The boundary is therefore the ACL: only `main` holds `core:event:allow-listen` (`capabilities/default.json`, `"webviews": ["main"]`). A Rust test asserts this against the compiled ACL, as `main.rs` `acl_tests` already does for custom commands.
- **Forgery yields navigation only.** The marker path is not a secret. Any local process of the same user can run `open -a <App>.app <marker>` and get exactly what a click gives: the window comes forward on 等你处理 with the oldest open item selected. It cannot carry an id, URL or command, and it cannot answer, approve or resolve anything. The host accepts no other URL and reads no file content: it compares canonical paths only. Readiness can be forged only by script in `main`, the only webview allowed to emit (`core:event:allow-emit`, same capability), and it only releases a pending navigation.
- No credentials, no token, no socket, no control-directory access in the helper (INV-CLOSED-001 unchanged). The host touches no other app's data (N1).

## Risks and dependencies

- **Depends on** C15 (merged; archive before this one), `shell-dispatch-and-activation` (listener plus the readiness emit, D-Q2), and the C4 follow-up `shell-frame-navigation-badge` for the `main.rs` registration line (D-Q1). Until both land, the host code is built and unit-tested but not wired, and a click behaves as today.
- [LaunchServices does not deliver the marker to an app that declares no document type] → tao implements `application:openURLs:`, and `openURLs:withApplicationAtURL:` names the app explicitly, so no type claim should be needed. This is unverified on the product bundle. The C15 1.2 check proves it. If it fails, declaring a private exported type in `tauri.conf.json` (C4) is the fallback, decided by the owner.
- [Activation during a page reload is delivered to the old page] → readiness is cleared on the main webview's page-load start. An activation in the short gap before that start is lost. The loss is harmless because it is navigation only, and the owner clicks again.
- [A stale or translocated helper registration opens a different bundle copy] → the host rejects a marker outside its own bundle, so that copy opens without navigation (C15 D6, registration check in its README 1.2).

## Decisions (lead, 2026-12-14, under the owner's rules)

- **D-Q1. Registration line in `main.rs` (C4-owned).** The C4 follow-up `shell-frame-navigation-badge` adds `let builder = notifier::activation::register(builder);` before `builder.run`. That change depends on this one, which provides the module. Only a plugin registered on the builder can see the open event of a launch. Setup closures run on `RunEvent::Ready` (`tauri-2.13.0/src/app.rs:1532-1535`), and a launch's Opened event can arrive before it. Plugins are initialised in `build()` (`app.rs:2809`).
- **D-Q2. Readiness handshake.** On a cold click the Opened event arrives before the webview registers its listener, and Tauri drops an emit with no listener. Once its `listen("notification-activated")` resolves, the shell emits `notification-activation-ready` with no payload (`shell-dispatch-and-activation` task 3.2). This uses the existing `core:event:allow-emit` and adds no capability. The host holds at most one pending activation until readiness and emits it exactly once afterwards. A cold click is never dropped. Without readiness, nothing is emitted. Rejected: a pull command `notification_activation_take`, which would need C4 capability and ACL edits (design D6).

No open owner question remains.
