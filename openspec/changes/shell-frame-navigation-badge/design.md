# Design: shell-frame-navigation-badge

## Context

See `proposal.md` "Why" for the two gaps. Constraints that shape the approach:

- `AppFrame` (`apps/shell/src/app/AppFrame.tsx`) reads modules from the registry with `useSyncExternalStore` (lines 27-31), keeps `selectedId` in `useState` initialised to the first module (line 32), and falls back to the first module when the selected id disappears (lines 34-35). A rail click calls `setSelectedId(mod.id)` (line 54). The pane is `activeModule.render(...)` (line 80), so switching modules unmounts the old pane and mounts the new one. Other modules' panes are not kept alive.
- The frame has no DOM test environment in `bun test` (no happy-dom or jsdom in `bunfig.toml` or `apps/shell/bunfig.toml`). Component unit tests use `renderToStaticMarkup` (`apps/shell/test/copy.test.ts:161`). Interaction is proven in Playwright WebKit against dev-only demos routed by `?demo=` (`apps/shell/src/App.tsx:284-289`: any unmatched demo name falls through to `FrameDemo`).
- Motion and design: ADR 0001 M1 (transform and opacity only), M2 (no layout animation), M5 (reduced motion); ADR 0002 G1 (the frame cites `design/screens/conversation/spec.md` Anatomy 0-1, per C4 proposal G1), G3 (light and dark baselines). The rail tile already marks the current destination with `data-selected` and a 3 px ink bar (`frame.css`, `.shell-rail__tile[data-selected="true"]::before`). Its only transition is `transform` on `:active` (`frame.css:34,42-44`).
- Tauri 2.13.0 (`Cargo.lock`). The `core:window` ACL manifest (`apps/shell/src-tauri/gen/schemas/acl-manifests.json`) defines `allow-set-badge-label` = `{commands: {allow: ["set_badge_label"]}}` with no scope, and its default set does not include it. Official docs (tauri.app, `Window.setBadgeLabel`): "macOS only … It is app-wide and not specific to this window … Requires the `core:window:allow-set-badge-label` permission (not included in `core:window:default`)". Capability reference: "If a window label matches any of the patterns in this list, the capability will be enabled on all the webviews of that window … prefer specifying `webviews` and omitting `windows`".
- The audit test (`apps/shell/test/capabilities-csp.test.ts`) has three parts: an allowlist check per capability file (lines 57-69, 109-117); the exact-set equality `{"core:default", ...registered commands} == ALLOWED_PERMISSIONS` (line 142); and a main-webview scope check that skips permissions not starting with `allow-` (line 164).

## Goals / Non-Goals

Goals: give the consumer a way to select a destination from outside the frame, without changing anything for callers that do not use it; grant the one native permission the existing badge code needs, as narrowly as Tauri allows, and keep the audit exact.

Non-goals (design level): no `RunEvent` callback or other host change beyond the one registration line; no frame-level activation store or event listener (the consumer owns the signal, `shell-dispatch-and-activation` D3 and D4); no API on `ModuleRegistry`; no new CSS, token or motion; no Rust code beyond the registration line and the `acl_tests` case.

## Decisions

### D1. A controlled-by-sequence request prop, not a controlled `selectedId`

`AppFrameProps` gains `navigate?: { readonly moduleId: string; readonly seq: number }`. This is the shape `shell-dispatch-and-activation` design D3 already targets. The frame remembers the last `seq` it applied. When it sees a `seq` it has not applied (including the one present at first render), it selects `moduleId` if that module is registered and records `seq` as applied in either case. Re-renders with the same `seq` change nothing, so a rail click after a request is not undone by the next parent render.

The selection logic is a pure exported function (`applyNavigation(state, request, moduleIds) → state`, with `state = { selectedId, appliedSeq }`). `AppFrame` calls it during render, using React's "adjust state when a prop changes" pattern, so the new pane renders in the same commit as the rail update and no frame shows the old pane. The `useState` initialiser applies a request already present at mount. The pure function is unit-tested directly, and the mount case through `renderToStaticMarkup`.

Alternatives:
- **Fully controlled `selectedId` plus `onSelect`.** It forces every caller, including `FrameDemo` and the browser fallback (`App.tsx:298`), to own selection state, and the default path would no longer be "unchanged". Rejected: larger surface, no extra capability.
- **Remount with a new `key`.** It drops every pane's ephemeral state (C14 D4: typed answers, review checkmarks). Rejected.
- **`select(id)` on `ModuleRegistry`.** The registry lists modules and is shared with later changes (C19). Selection is frame UI state. Rejected (same reason as `shell-dispatch-and-activation` D3).
- **A boolean or id-only prop.** A repeated activation that targets the module already in the request could not be told apart from a re-render. The sequence number makes each signal distinct. Rejected.

An unknown `moduleId` is ignored silently, not logged. The frame cannot tell a stale request from a programming error, and the consumer registers its modules before rendering (`apps/shell/src/App.tsx:129-133`). The Playwright spec covers the case.

### D2. Focus fallback only when focus would be lost

After a request changes the selection, an effect checks `document.activeElement`. If it is `body` or `null` (the replaced pane held focus and unmounted), the frame focuses the selected rail tile. Otherwise it leaves focus alone. React runs child effects before parent effects, so a target pane that places focus itself in its mount effect (as `shell-dispatch-and-activation` D3 does for the active needs-you item) keeps it. This keeps the existing frame rule "never leave focus on `body` after a state change" (`openspec/specs/shell-foundation/spec.md`, "Keyboard and accessibility of the frame") for the new state change.

Alternatives: never move focus (violates that rule when the old pane held focus); always focus the rail tile (steals focus from the pane that placed it); focus the content region with `tabIndex=-1` (adds a DOM attribute to every frame, which changes the default markup, and the global `[tabindex]:focus-visible` ring in `apps/shell/src/theme/index.css:91` could draw on the content pane). Rejected.

### D3. No visual change, proven by the existing baselines

The request path reuses the click path's state, so the tile shows the same `data-selected` styling and ink bar. The change adds no CSS, so no new motion exists to check against M1, M2 or M5. Proof: all baseline specs (`baseline.spec.ts`, `baseline-approval.spec.ts`, `baseline-work-surfaces.spec.ts`) run without `--update-snapshots` and pass, and `git diff --exit-code -- apps/shell/test/baseline` is empty. None of these compositions passes `navigate`, so they exercise the default path that must stay unchanged. The new demo mode is not baselined: it shows the same frame states as `one-module`.

### D4. The badge permission in the existing main-only capability

Add the string `core:window:allow-set-badge-label` to `default.json`'s `permissions`. That file already has `webviews: ["main"]` and no `windows` (the C4 fix `330ddec3` "scope the channel capability to the main webview"). Update its `description` to name the badge.

Alternatives:
- **A separate `badge.json` capability.** It isolates the grant but adds a second file that must also stay main-only, with the same effective boundary: Tauri merges all capabilities matching a webview. Rejected as more surface for no narrowing.
- **`core:window:default` or a `core:window:allow-*` glob.** Grants dozens of unrelated window commands. Rejected.
- **`allow-set-badge-count`.** The controller sends `99+` (`controller.ts:92`), which a count cannot express, and the call site uses `setBadgeLabel` (`notifications/tauri.ts:33`). Rejected; C10's design text mentions `set_badge_count` (`openspec/changes/attention-notifications/design.md:161`), but the code is the source of truth.
- **A custom Rust command that sets the badge.** It is a new IPC command plus a manifest entry, which is more code than the built-in permission, with no narrower effect. Rejected.

The badge is app-wide, so restricting it to one window does not restrict its effect. What the scope does restrict is who may call it: only the `main` webview.

### D5. The audit stays an exact set and covers `core:` scope

`capabilities-csp.test.ts` splits its allowlist into `CORE_PERMISSIONS = ["core:default", "core:window:allow-set-badge-label"]` and the app command permissions. `ALLOWED_PERMISSIONS` is their union. The equality at line 142 becomes `new Set([...CORE_PERMISSIONS, ...registered.map(commandPermissionId)])`, so adding or removing any permission without updating the test fails. A new assertion requires the main capability to grant every entry of `CORE_PERMISSIONS`. The scope check moves into a pure `auditScope(doc)` helper that inspects every permission, not only `allow-` ones, so a `core:` grant to a `windows` match or to another webview fails. Red-first fixtures: a capability with `windows: ["main"]` granting the badge permission, and one granting `core:window:allow-set-badge-count`.

`cargo clippy -p talktalk-shell` runs `tauri-build`, which resolves every capability permission against the ACL manifests and fails on an unknown identifier. That catches a misspelt identifier.

### D6. The activation plugin is registered on the builder, by one line in `main.rs`

`main.rs` adds `let builder = notifier::activation::register(builder);` directly after `let builder = daemon::register(builder);` and before `builder.run(app_context())`. `notifier` is already a module of the binary crate (`main.rs:4`), and `activation` is declared in `notifier/mod.rs` by `notify-activation-signal` task 3.3. The order relative to `daemon::register` does not matter: one adds a `setup` closure, the other a plugin. Both are in place before `build()` initialises plugins (`tauri-2.13.0/src/app.rs:2809`).

Alternatives:
- **Register from C6's `setup` closure through `AppHandle::plugin`.** It runs on `RunEvent::Ready` (`app.rs:1532-1535`), after a cold launch's `Opened` event, and the closure is a C6 file. Rejected (also rejected in `notify-activation-signal` D4).
- **`Builder::build(ctx)?.run(|app, event| …)` in `main.rs`.** It moves recognition into C4's file and changes more lines. Rejected.

Proof: a structural test in `capabilities-csp.test.ts`, which already parses `main.rs` (`extractRegisteredCommands`). It requires exactly one occurrence of `notifier::activation::register(builder)`, after `tauri::Builder::default()`, before `builder.run(`, and outside any closure: no `|` closure opener between the builder chain start and the call. A behavioural test would need a running event loop, which `cargo nextest` cannot host headless. The plugin's own behaviour is unit-tested in `notify-activation-signal`. `cargo clippy` proves the call compiles against the real signature.

### D7. Compiled-ACL test for the badge permission

`main.rs` `acl_tests` already resolves custom commands against the compiled ACL (`main.rs:39-83`). It gains a case for the plugin command key `plugin:window|set_badge_label`: allowed for (`main`, `main`), denied for (`other`, `other`) and (`main`, `secondary`). `plugin:window|set_badge_count` is denied for (`main`, `main`). This is the same mechanism `notify-activation-signal` D7 uses for `plugin:event|listen`. It proves the native grant without running the app, which the JSON audit alone cannot. The manual Dock check (task 2.5) remains for the visible effect.

## Risks / Trade-offs

- [A consumer passes a new object with the same `seq` on every render] → harmless: only an unapplied `seq` acts. Covered by the unit test.
- [A consumer reuses an old `seq` after the frame remounts] → the remounted frame has no applied history, so it applies the request once at mount. This is intended: a request present at mount wins over the default first module.
- [The ACL is enforced only in the native runtime] → the IPC shim cannot prove the grant. The audit test proves the file content, the compiled-ACL test (D7) proves the grant resolves for `main` only, and manual task 2.5 proves the visible effect.
- [The structural registration test is text-based] → it pins one line in a file this change owns. Behaviour is covered by `notify-activation-signal`'s tests and its end-to-end check (its task 4.1).
- [The badge permission lets the WebView set arbitrary Dock text] → only from the main webview, which already holds the owner channel. The WebView has no network (CSP), and the text is limited to what shell code passes.

## Migration Plan

No data migration. Rollback is reverting the commits. The prop is optional and unused until `shell-dispatch-and-activation` lands. Removing the permission restores the current behaviour, where C10's controller reports its sync error. Removing the registration line returns clicks to today's behaviour: the window opens and no event is emitted. Archive: the delta modifies the main `shell-foundation` spec directly (C4 is archived), so this change can archive before or after `shell-dispatch-and-activation`.
