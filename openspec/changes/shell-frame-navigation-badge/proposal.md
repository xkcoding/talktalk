# Proposal: shell-frame-navigation-badge (follow-up to C4 `shell-foundation`)

- **Stage:** 06 (build), `docs/process/stages.md`.
- **Owner:** C4 `shell-foundation` (archived at `openspec/changes/archive/2026-12-10-shell-foundation/`; main spec `openspec/specs/shell-foundation/spec.md`). Owner decision 2026-12-14: C4 files are changed only by a C4 follow-up, limited to an optional navigation prop on `AppFrame` and the `set-badge-label` capability for the Dock badge. Lead decision 2026-12-14 adds a third item under the same rule: the one line in `apps/shell/src-tauri/src/main.rs` that registers the C15 activation plugin on the Tauri builder.
- **Consumer:** `shell-dispatch-and-activation` (C14 follow-up; its design D2, D3 and owner question Q4, tasks 2.4 and 3.3), `notify-activation-signal` (its proposal Q1 and task 3.5 need the `main.rs` registration line), and through them C16 `slice1-closed-loop-e2e` tasks 4.4 (presence with a working badge sync) and 8.1 (notification activation opens 等你处理).
- **Depends on:** `notify-activation-signal` (task 3.3, which creates `apps/shell/src-tauri/src/notifier/activation.rs` with `pub fn register(builder: Builder<Wry>) -> Builder<Wry>`, design D4 of that change). The registration line cannot compile before that module exists, so task group 3 lands after it. Groups 1 and 2 have no dependency.

## Vision sections served

- §4 P1 (minimal human attention): a notification click must land on the queue that needs the owner, and the Dock tile must show how many items wait, so the owner never polls.
- §4 P9 (experience above all): the app opens where the owner is needed, with no reload and no lost pane state.
- §5 U2 (each question reaches the owner once, in context): the Dock badge shows the one needs-you count (C10 `attention` spec, "One needs-you count") and the activation path reaches the item.
- §4 P8 (quality by mechanism): the capability audit test stays an exact allowlist, so the one new native permission is reviewed and pinned.

## Why

Three C4 surfaces block the shell half of Slice 1:

1. **The frame cannot be told to switch destinations.** `AppFrame` keeps the selected module in private state (`apps/shell/src/app/AppFrame.tsx:32`), and only a rail tile click changes it (`AppFrame.tsx:54`). `shell-dispatch-and-activation` design D3 must open 等你处理 when the shell receives the `notification-activated` event (owner decision 2026-12-14). It cannot do that from outside the frame without remounting `AppFrame`, which would drop every pane's ephemeral state (a typed answer, review checkmarks).
2. **The Dock badge call is denied.** C10's notification controller calls `setBadgeLabel` whenever the needs-you counter changes (`apps/shell/src/notifications/controller.ts:92-95`). The Tauri bridge forwards it to `getCurrentWindow().setBadgeLabel` (`apps/shell/src/notifications/tauri.ts:33`), which invokes `plugin:window|set_badge_label`. The only capability (`apps/shell/src-tauri/capabilities/default.json`) grants `core:default`, and the `core:window` default set does not include `allow-set-badge-label` (`apps/shell/src-tauri/gen/schemas/acl-manifests.json`, `core:window.default_permission`; Tauri docs: "Requires the `core:window:allow-set-badge-label` permission (not included in `core:window:default`)"). Once `LiveTauriShell` creates the controller, every count change is rejected, and the controller publishes 「通知状态未能同步，请重试。」 (`controller.ts:64,80`).

3. **The activation plugin is not on the builder.** `main.rs` builds `tauri::Builder::default()` with commands, adds C6's `daemon::register(builder)` (a `setup` closure), and calls `builder.run(app_context())` (`main.rs:13-36`). It registers no plugin. `notify-activation-signal` recognises a notification click as `RunEvent::Opened` in an internal plugin (its design D4). A cold-launch Opened event can arrive before `setup` runs on `RunEvent::Ready` (`tauri-2.13.0/src/app.rs:1532-1535`), and plugins are initialised in `Builder::build` (`app.rs:2809`). So only a plugin added to the builder before `run` sees it. Without the line, a real banner click never emits `notification-activated`.

Impact if not fixed: `shell-dispatch-and-activation` must edit C4 files as declared exceptions, which the owner ruled out. C16 8.1 cannot pass, and the live shell shows a sync error instead of a Dock count.

## Current workflow and evidence

- Frame selection is proven by `apps/shell/test/frame.spec.ts` ("one-module frame … switches panes without reload") through rail clicks only. The frame baselines `frame-empty`, `frame-one-module` and `frame-disconnected` (light, dark, reduced) are in `apps/shell/test/baseline/` and are compared by `apps/shell/test/baseline.spec.ts` with `toHaveScreenshot`.
- The capability audit `apps/shell/test/capabilities-csp.test.ts` asserts that `{"core:default"} ∪ {allow-<command> for each command registered in main.rs}` equals `ALLOWED_PERMISSIONS` (line 142). Its main-webview scope check (lines 157-167) only inspects permissions that start with `allow-`, so a `core:` permission granted to another window would not be caught.
- Tauri is pinned at 2.13.0 (`Cargo.lock`, crate `tauri`) and `@tauri-apps/api` at 2.13.0 (`apps/shell/package.json`). The ACL manifest for that version defines `core:window:allow-set-badge-label` with commands `allow: [set_badge_label]` and no scope.

## What Changes

- `AppFrame` accepts an optional navigation request: a destination module id plus a sequence number. Each distinct sequence number selects the named module once, exactly like a rail click, with no remount and no reload. A request for an unregistered id is ignored. Without the prop, rendering and behaviour are byte-for-byte what they are today. If focus is left on `body` after a request is applied, the frame moves it to the selected rail tile (the frame's existing "never leave focus on `body`" rule).
- `apps/shell/src-tauri/capabilities/default.json` (scoped to `webviews: ["main"]`, no `windows`) adds exactly `core:window:allow-set-badge-label`. No other `core:window` permission, no `set-badge-count`, no new capability file.
- `apps/shell/test/capabilities-csp.test.ts`: the exact expected set becomes `{"core:default", "core:window:allow-set-badge-label"} ∪ {app command permissions}`. The main-webview scope check covers every granted permission, including `core:` ones.
- `apps/shell/src-tauri/src/main.rs` gains exactly `let builder = notifier::activation::register(builder);` after `daemon::register(builder)` and before `builder.run(...)`. `main.rs` `acl_tests` gains a case asserting that the compiled ACL grants `plugin:window|set_badge_label` to (`main`, `main`) only, and denies `plugin:window|set_badge_count`.
- A dev-only frame demo mode (`apps/shell/src/app/FrameDemo.tsx`, excluded from release builds by `apps/shell/test/release-routes.test.ts`) drives the request for the Playwright spec.

## Capabilities

### New Capabilities
None.

### Modified Capabilities
- `shell-foundation`: MODIFIED "WebView isolation" (the exact permission set, including the badge permission). ADDED "Frame navigation request", "Launch-time host plugins on the builder" and "Critical errors of frame navigation and the badge permission".

## Scope and non-goals

In scope: `apps/shell/src/app/AppFrame.tsx`, `apps/shell/src/app/FrameDemo.tsx` (demo mode only), `apps/shell/src-tauri/capabilities/default.json`, `apps/shell/src-tauri/src/main.rs` (the registration line and `acl_tests` only), `apps/shell/test/capabilities-csp.test.ts`, and new tests `apps/shell/test/app/frame-navigation.test.ts` and `apps/shell/test/frame-navigation.spec.ts`.

Non-goals: the activation plugin itself, marker recognition and the readiness handshake (`notify-activation-signal`); any other `main.rs` change, including commands or a `RunEvent` callback; the activation listener, the activation store, the selection of the oldest open item and the `LiveTauriShell` wiring (all `shell-dispatch-and-activation`); the native emitter of `notification-activated` (C15 follow-up); any change to the notification controller or bridge (C10); `setBadgeCount`, a numeric badge API, or any other window permission; a new capability file or any `windows` entry; deep links to a single item; any visual change to the frame; owner-approved external checks (not in Slice 1, owner 2026-12-14); any C16 path.

## Guardrails and human review points

- Navigation only selects a destination. It sends no command, changes no row and leaves every other pane's state alone.
- The badge permission writes a short label to the app's Dock tile. It reads nothing, takes no scope, and is granted to the main webview only. The audit test pins it by name, so any further permission fails the test until a reviewed change adds it.
- Review point: the owner confirms on a running app that the Dock badge shows the needs-you count (task 2.5, manual). The compiled-ACL test proves the grant, but only a running app shows the Dock tile.

## Success criteria

- `bun test apps/shell/test/app/frame-navigation.test.ts` and `bunx playwright test -c apps/shell/playwright.config.ts frame-navigation` pass. Both fail on the current code.
- `bunx playwright test -c apps/shell/playwright.config.ts frame shell baseline` passes without `--update-snapshots`, and `git diff --exit-code -- apps/shell/test/baseline` shows no change. This is how "no visual change" is verified: every frame and catalogue baseline, in light, dark and reduced motion, matches the committed PNG.
- `bun test apps/shell/test/capabilities-csp.test.ts` passes with the new expected set. It fails before the capability edit.
- `cargo clippy -p talktalk-shell --all-targets --locked -- -D warnings` passes; the Tauri build resolves the new identifier against the 2.13.0 ACL.
- `cargo nextest run --profile ci -p talktalk-shell acl_tests` passes with the badge case (red before the capability edit).
- `bun test apps/shell/test/capabilities-csp.test.ts` asserts that `main.rs` registers `notifier::activation::register(builder)` on the builder, outside any closure and before `builder.run`. It fails before the line is added. `cargo clippy -p talktalk-shell --all-targets --locked -- -D warnings` passes with `notify-activation-signal` merged.
- Manual: the Dock badge shows the count on a running app, with no sync error.

## Security considerations

- The registered plugin has no commands, so it adds no IPC surface and no ACL entry (`notify-activation-signal` D4). Its security properties (marker recognition, delivery only to `main`) belong to that change.
- No new IPC command, no opener, filesystem, shell, process, HTTP or dialog permission; CSP unchanged (`connect-src 'self' ipc:`).
- `set_badge_label` accepts an optional string and sets app-wide Dock text (Tauri docs: "It is app-wide and not specific to this window"). The only caller is C10's controller, which passes `undefined`, a decimal count or `99+` (`controller.ts:92`). Narrowest grant available in Tauri 2.13: the single command permission (it has no scope), in a capability that matches only the `main` webview.
- The navigation request carries a module id chosen by shell code. It is never read from an event payload (the activation event is payload-less by owner decision), so no external input can select an arbitrary destination.

## Risks and dependencies

- [The consumer still plans the two edits as declared exceptions] → `shell-dispatch-and-activation` tasks 2.4 and 3.3 and its Q4 become "use `shell-frame-navigation-badge`". The lead updates that draft; this change does not edit it.
- [A request seen before the target module registers is lost] → by design. The consumer registers its modules before rendering the frame (`registerWorkSurfaces` runs in `LiveTauriShell`'s state initialiser, `apps/shell/src/App.tsx:128-131`) and issues a new sequence number for each signal.
- [Programmatic focus on a rail tile can show its tooltip when the last input was the keyboard] → the same behaviour as tabbing to the tile, which the frame spec already requires ("Hover is never the only path"). The fallback only fires when focus would otherwise be on `body`.
- [`notify-activation-signal` not merged or its `register` signature changes] → task group 3 stays open; groups 1 and 2 can merge alone. The line compiles only against the signature quoted above.
- [Badge permission refused in review] → C10's controller keeps reporting its sync error. Presence and navigation are unaffected.
