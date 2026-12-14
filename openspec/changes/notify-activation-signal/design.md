# Design: notify-activation-signal

## Context

- **Helper today** (`apps/notifier/src/native.rs`). On a no-argument launch, `listen()` installs `ClickDelegate`, runs `NSApplication`, and exits with code 2 after 10 s if no response arrives. `received()` checks `actionIdentifier == UNNotificationDefaultActionIdentifier`. Only then does it run `/usr/bin/open <enclosing app>` with `env_clear()`, and it exits 0 or 1. `enclosing_app(exe)` accepts only the sixth ancestor of `…/Contents/Helpers/Notifier.app/Contents/MacOS/notifier` when that ancestor is an absolute `*.app`. The helper's unsafe code is confined to this file (C15 apply decision 1). The binary `main.rs` forbids unsafe.
- **Helper bundle** (`apps/notifier/bundle.sh`, `stage_helper`). It builds `Contents/{MacOS,Resources,Info.plist}` in a temp directory and signs the helper ad hoc with the hardened runtime. Tauri then copies `Helpers/Notifier.app/Contents` into the app (`tauri.conf.json` `bundle.macOS.files`). `check_placement` asserts the only `Notifier.app` under `target/` is the nested one.
- **Shell host** (`apps/shell/src-tauri/src/main.rs`, C4-owned with declared exceptions for C6 and C15). It uses `tauri::Builder::default()` with commands, then `daemon::register(builder)` (a `setup` closure), then `builder.run(app_context())`. There is no `RunEvent` callback and no plugin. The C15 module `src/notifier/mod.rs` holds `helper_path(shell_exe)`, which validates `<x>.app/Contents/MacOS/<exe>` and rejects `..`.
- **Tauri 2.13.0 / tao 0.38.0** (`Cargo.lock`; sources read from the local cargo registry):
  - `application:openURLs:` produces `RunEvent::Opened { urls }`. `applicationShouldHandleReopen:hasVisibleWindows:` produces `RunEvent::Reopen` (`tao/src/platform_impl/macos/app_delegate.rs:83-92,153-158`; `tauri/src/app.rs:3001-3007`).
  - `Builder::build` initialises plugins (`app.rs:2809`). `on_event_loop_event` forwards every run event to the plugins (`app.rs:3027-3031`). User `setup` runs on `RunEvent::Ready` (`app.rs:1532-1535`).
  - `emit_to(target, …)` filters JavaScript listeners by target. A listener registered with target `Any` matches any filter (`event/listener.rs:360-365`). Only webviews that registered a listener receive the event (`listener.rs:313-345`), so an event emitted before registration is lost.
  - `plugin:event|listen` registers a JavaScript listener for the calling webview (`event/plugin.rs:15-22`). The ACL gates it as `core:event:allow-listen`.
- **Shell contract** (`shell-dispatch-and-activation` design D4 and task 3.2). The shell listens once for `notification-activated` on the main window, ignores any payload and recognises no other name.

## Goals / Non-Goals

Goals: one `notification-activated` emission per click, delivered to `main` and only `main`, both when the click starts the app and when the app is already running. Ordinary opens stay exactly as today. The pure decision logic is unit-testable without a GUI.

Non-goals: item-level routing, any state in the helper, any change to posting, permission or the core.

## Decisions

### D1. How the click identifies itself: a marker document opened with the app

The helper opens a fixed marker file inside its own signed bundle, with the main app named explicitly. The app receives it as `application:openURLs:`, and tao turns that into `RunEvent::Opened`. This works on a cold launch (LaunchServices launches the app with an open-documents event) and on a running app (the event is delivered to the running process) through the same path.

Alternatives considered:

| Option | Cold launch | Running app | Distinguishes a click from a Dock or Finder open | Cost |
|---|---|---|---|---|
| **Marker document (chosen)** | `Opened` | `Opened` | Yes: only this path carries the marker | Small native call in the helper, one empty file |
| `open <App> --args --notification-activated` | argv | args dropped by LaunchServices on a running app (C15 D1 "`open` argument loss on a running app") | Cold only | — |
| `RunEvent::Reopen` alone (the current `open <App>`) | not sent (cold launch is `oapp`) | sent | No: a Dock click sends the same event | — |
| URL scheme / `tauri-plugin-deep-link` | `Opened` | `Opened` | Yes | Registers a system-wide handler that any app or web page can invoke; rejected in C15 D6 |
| `tauri-plugin-single-instance` + `open -n --args` | argv | forwarded argv | Yes | New dependency, a second process briefly with a Dock tile (P9), and LaunchServices already keeps one instance |
| Distributed notification or custom Apple Event | needs a race-free buffer | yes | Yes | New unsafe AppKit code in the shell (today the shell has none) and a broadcast any process can post |
| Marker file written at click time (handoff) | yes | yes | Yes | The helper would write state, against C15 D8 |

The marker is `Contents/Helpers/Notifier.app/Contents/Resources/notification-activation`: empty, fixed and covered by the helper's code signature. The bundle-relative path is the contract. The file content is never read.

### D2. Helper: NSWorkspace with an explicit configuration, not `/usr/bin/open`

For the default action, `received()` calls `NSWorkspace.sharedWorkspace.openURLs:[marker] withApplicationAtURL:app configuration:cfg completionHandler:`. If LaunchServices reports an error, `open_click` makes one app-only request through `openApplicationAtURL:configuration:completionHandler:` (review L2). This brings the app forward without requesting navigation. An unknown outcome, such as a dropped callback, never triggers another request.

Both requests use the enclosing app from `activation_target(exe)`, an empty environment, `activates = true`, `addsToRecentItems = false` and `promptsUserIfNeeded = false`. The helper waits for each completion, calls `done` once and exits 0 if either request succeeded or 1 if neither succeeded. Other actions open nothing and exit 0. The injected opener in `apps/notifier/src/native.rs` tests the request sequence and result without launching an app.

- Why not `/usr/bin/open -a <App> <marker>`: `open(1)` has no option to keep the document out of Recent Items. LaunchServices exposes that choice only as a launch flag (`kLSLaunchDontAddToRecents`) or as `NSWorkspace.OpenConfiguration.addsToRecentItems`. The marker would otherwise show up under Apple menu → Recent Items after every click, which is visible clutter (P9). NSWorkspace also removes a subprocess and `PATH` handling.
- APIs used: `objc2-app-kit 0.3.2`. `openURLs_withApplicationAtURL_configuration_completionHandler` requires the features `NSRunningApplication` and `block2`. `NSWorkspaceOpenConfiguration::setActivates`, `setAddsToRecentItems` and `setPromptsUserIfNeeded` require `NSWorkspace` (`objc2-app-kit-0.3.2/src/generated/NSWorkspace.rs:72-75,359,368,377`). `objc2-foundation` needs `NSURL` and `NSArray`. These enable features of already locked crates and add no crate.
- Unsafe stays in `native.rs` with documented `SAFETY` comments (Clippy `undocumented_unsafe_blocks = "deny"`).
- The helper reads nothing from the response except `actionIdentifier`. Identifier, title, body and `userInfo` never leave the notification.

### D3. Bundle: the marker is installed before signing

`stage_helper` runs `install -m 644 /dev/null "$contents/Resources/notification-activation"` before `sign_bundle`, so the seal covers it. `check_placement` (used by `--check`) also requires the nested marker to be a regular, empty file. `owner-check.sh` asserts the same before `--status` or `--banner`. `codesign --verify --strict --deep` already runs on the outer app and would fail on a later change to the file.

### D4. Host: an internal plugin with no commands

`apps/shell/src-tauri/src/notifier/activation.rs` (declared from `notifier/mod.rs`, a C15 path) exposes `pub fn register(builder: Builder<Wry>) -> Builder<Wry>`. That adds `tauri::plugin::Builder::new("notification-activation")` with:

- `setup`: manages `Mutex<Activation>`, computes `marker` once from `std::env::current_exe()`, and registers `app.listen_any("notification-activation-ready", …)`. When run outside a bundle (dev, tests) the marker is `None` and the plugin does nothing.
- `on_event`: `RunEvent::Opened { urls }` is passed to the pure decision. `RunEvent::Reopen` and every other event are ignored.
- `on_page_load`: `PageLoadEvent::Started` for the webview labelled `main` clears readiness.

The plugin has no commands, so it needs no ACL entry. The existing `core:default` grants already cover the events it uses. Only the registration line lives in `main.rs`, added by the C4 follow-up `shell-frame-navigation-badge` (proposal D-Q1).

Alternatives: `Builder::build(ctx)?.run(|app, event| …)` in `main.rs` changes more C4 lines for the same effect. Calling `AppHandle::plugin` from C6's setup closure runs on `Ready`, which is too late for a launch's Opened event, and the closure is C6's file.

### D5. Recognition: canonical path equality, nothing else

`is_marker(url, marker)` is pure. It accepts a URL only when the scheme is `file`, the host is empty or `localhost`, and there is no query or fragment. `to_file_path()` must succeed, and that path must equal `marker`. The impure wrapper canonicalises the URL path first, failing closed. The marker itself is `canonicalize(helper bundle path + suffix)`. Rules:

- The marker comes from the shell's own executable through the same validation as `helper_path` (absolute, no `..`, `<x>.app/Contents/MacOS/<exe>`). A marker inside another copy of the app, such as another worktree or a stale registration (C15 D6), never matches.
- The rule is any URL matching. An Opened event that also lists other URLs still counts as one activation, and the other URLs are ignored. Several marker URLs in one event count as one activation.
- Nothing is read from the file. `canonicalize` resolves the path only.

### D6. Exactly once: a two-flag state machine

```text
Activation { ready: bool, pending: bool }
opened(marker)  : ready  → Emit            (pending unchanged = false)
                  !ready → pending = true  (Buffer)
ready_signal    : pending → pending = false, ready = true, Emit
                  !pending → ready = true  (Nothing)
page_started    : ready = false            (pending kept)
```

`decide` returns the effect. The plugin applies it after releasing the lock, because Tauri's `emit` can evaluate script on the main thread (comment at `manager/mod.rs:598-599`). Each `Emit` is exactly one `emit_to("main", "notification-activated", ())`. On every recognised activation, whether buffered or not, the plugin also calls `unminimize`, `show` and `set_focus` on the `main` webview window if it exists. The owner asked for the window by clicking (P9). A cold launch shows the window anyway.

Properties, each a unit test with a fake effect sink:

- Warm click: one emit.
- Cold click: zero emits until readiness, then one.
- Two clicks before readiness: one emit. Two clicks after readiness: two emits. Both clicks land on the same screen, so merging during startup loses nothing.
- Readiness twice without a click (reload, HMR): no emit.
- Reload: readiness cleared at page start, so a click in between is buffered for the new page.
- Reopen or an unrecognised URL: no emit, no window change.

Readiness source: the event `notification-activation-ready`, which the shell emits after its listener registration resolves (proposal D-Q2, `shell-dispatch-and-activation` task 3.2). `listen_any` receives it from any target. Only `main` can emit (`core:event:allow-emit` lives in the `main`-only capability). Its payload is ignored.

Alternative to the handshake: a pull command `notification_activation_take` returning and clearing `pending`. This is the pattern of the Tauri v2 file-association guide for a cold-start `Opened` and of C6's `daemon_banner`. It is robust and needs no event round trip. It also adds an IPC command, an `allow-…` permission in `capabilities/default.json`, the capability audit allowlist and the `main.rs` ACL test list, all C4-owned. Without either mechanism, an emit at `Ready` or at page-load finish races the listener registration and can be dropped, so a timing-based emit is rejected.

### D7. Delivery only to `main`

`emit_to("main", …)` alone does not exclude another webview: a listener with target `Any` matches every filter (`listener.rs:360-365`). The guarantee is the ACL. `capabilities/default.json` lists only `main`, so no other webview can call `plugin:event|listen`. A test in `activation.rs` resolves `plugin:event|listen` against the compiled ACL through `crate::app_context()`. Child modules can see private items of the crate root. The test expects access for (`main`, `main`) and none for (`other`, `other`) or (`main`, `secondary`), mirroring `main.rs` `acl_tests`. If a later change adds a webview to the capability, this test fails and forces a review of this decision.

## Risks / Trade-offs

- [LaunchServices refuses or reroutes the marker for an app with no declared document type] → the explicit `withApplicationAtURL:` should deliver regardless. This is unverified on the product bundle, and C15 1.2 checks it first. Fallback: a private exported type in `tauri.conf.json` `bundle.fileAssociations` (C4) by owner decision.
- [The completion handler never fires] → the helper's existing 10 s exit timer still bounds the process (`listen()`).
- [Shell never emits readiness (onboarding build, or `shell-dispatch-and-activation` not landed)] → the pending flag stays set and nothing is emitted. The window still comes forward. This is today's behaviour plus focus.
- [Click lands while the page is reloading, before `Started`] → delivered to the unloading page and lost. Navigation only, so the owner clicks again.
- [Forgery by a local process] → equivalent to a click. Accepted and stated in the proposal's security section.

### Accepted LOW findings from security review

The following risks apply to `apps/shell/src-tauri/src/notifier/activation.rs`.

- **L1 (D6).** A readiness event carries no source page identity. After a reload starts, a late event from the previous page can release a pending click before the new page listens. One click can be lost. The owner can click again.
- **L3 (D5).** The open-URL handler calls `canonicalize` on the main thread. A slow filesystem can delay the UI while the handler resolves local file paths.
- **L6 (D4).** The host computes the canonical marker path once at startup. Moving the running app causes it to reject clicks from the new path until the app restarts.

## Migration Plan

No data. Rollback: revert the helper to `/usr/bin/open <App>` and drop the registration line. The shell then never receives the event and behaves as before. Archive order: C15 `notify-when-shell-closed` first (this delta modifies its "Click behavior"), then this change.
