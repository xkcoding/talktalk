# Design: shell-dispatch-and-activation

## Context

See `proposal.md` "Why" for the three gaps and their source lines. Constraints that shape the approach:

- C14 owns `apps/shell/src/{lanes,review,approval,settings}/**` (C14 `tasks.md` header). `App.tsx`, `app/AppFrame.tsx` and `src-tauri/capabilities/default.json` were written by C4 `shell-foundation` (archived) and later edited by C6 and C15 (`git log -- apps/shell/src/App.tsx`: `c67b76ac`, `0fb4e914`). The lead assigned the `LiveTauriShell` wiring to this follow-up (gap list, owner decision 2026-12-14). This change edits no other C4-owned file: the `AppFrame` navigation prop and the badge capability come from the C4 follow-up `shell-frame-navigation-badge` (owner decision Q4, 2026-12-14).
- The WebView holds no opener, filesystem or shell permission (C14 design D5; `apps/shell/test/capabilities-csp.test.ts` forbids `shell:`, `fs:`, `process:`, `opener:`, `http:` and `dialog:`). `core:default` already grants `core:window:allow-is-focused` and `core:event:allow-listen` (`apps/shell/src-tauri/gen/schemas/acl-manifests.json`: `core:window` and `core:event` default sets). It does not grant `allow-set-badge-label`; `shell-frame-navigation-badge` adds it.
- `@tauri-apps/api` 2.13.0: `isFocused()` invokes `plugin:window|is_focused` (`window.js:514`), `onFocusChanged` listens to `tauri://focus` and `tauri://blur` (`window.js:2132-2136`, `event.js:50-52`), `setBadgeLabel` invokes `plugin:window|set_badge_label` (`window.js:1795`), and `listen` invokes `plugin:event|listen` (`event.js:139`). The Playwright IPC shim of `apps/shell/test/connection.spec.ts` and C16's `e2e/slice1/shim/browser.ts` (C16 lane branch) implement this `__TAURI_INTERNALS__` shape, so every path below is drivable without the Rust host (C16 design D3).
- Motion: ADR 0001 M1 (transform and opacity only, no JS animation), M2 (no layout animation), M5 (reduced motion). Design gates: ADR 0002 G1 (cite the approved screen), G3 (light and dark baselines per state), G5 (states only through the registry components).

## Goals / Non-Goals

Goals: make the production composition equal to what C14's tests already prove on demo compositions; define the shell half of the activation contract precisely enough that a C15/C4 emitter and C16's shim can target it.

Non-goals (design level): no change to `createNotifications`, `createTauriNotificationBridge`, `routeFor` or the approval and question cards; no new status word, glyph or colour; no protocol type.

## Decisions

### D1. Dispatchable changes come through a port, filtered per repo

`registerWorkSurfaces` replaces `options.changes: readonly string[]` (`lanes/register.tsx:7-10`) with a change source: a pure function from the projection rows `LanesModule` already holds (`useTopicRows`, `LanesModule.tsx:87`) to a map of repo id to change ids. `DispatchSheet` receives the map, shows the selected repo's list, and resets the selected change when the repo changes. Today `changeId` is initialised once from a flat list (`DispatchSheet.tsx:47`) and can be dispatched against another repo. `LanesModule` passes `onDispatch` when any repo has at least one change, which keeps the board rule at `LanesModule.tsx:128`. `WorkSurfacesFlowDemo` gets a fixed source that returns `FLOW_CHANGES` for every repo, so its transcripts stay byte-identical.

The production source reads the per-repo change list that `core-repo-onboarding` adds to the `repos` projection (owner decision Q1, 2026-12-14). It fits C14 D1 (the shell renders projections and invents nothing) and stays live without a refresh control. The field's exact name is that change's; task 1.3 binds to it.
- Rejected (owner): a typed change id checked only by the core preflight (`apps/core/src/dispatch/gate.ts:106,150`). It needs an input and copy that D1 does not draw.
- Rejected: the shell reads `openspec/changes/` through a Tauri command. That needs a filesystem path in the WebView, which C14 D5 and the capability audit forbid.
- Rejected: derive the list from past task rows (`TaskRow.changeId`). A new change never appears in it.

Tasks 1.1, 1.2 and 1.4 use a fake source and do not wait for `core-repo-onboarding`; task 1.3 does.

### D2. One registry and one controller per live shell, created beside the client

`LiveTauriShell` already creates its client in a `useState` initialiser (`App.tsx:128`). It also creates `createVisibleSubjectsRegistry()` there and passes it to `registerWorkSurfaces` as an option. The controller is created in the effect that connects the client (`App.tsx:142-156`): `createNotifications(client, visible, createTauriNotificationBridge(rejectingOpener), tauriNotifier)`, and `dispose()` runs in the same cleanup that closes the client. This mirrors `NotifierOnboardingCheck` (`App.tsx:104-123`) but uses the live client, so presence goes over the same owner channel the screens use (`createTauriNotificationBridge` sends presence through `channel_command`, `notifications/tauri.ts:32`).

- The opener rejects, as in the onboarding check (`App.tsx:109-111`). Only `NotificationPermissionBanner` calls `openSettings`, and this change does not mount it (non-goal). The controller reports a rejected open as its error string instead of opening a URL from the WebView.
- The registry flows `registerWorkSurfaces` → `LanesModule` → `NeedsYou`, `LanesBoard`, `TaskScreen` → `LaneDetail` / `ReviewScreen`. Those components already call `useRegisterVisibleSubjects` (`routing.ts:146-154`), which releases on unmount, so switching modules releases a pane's subjects without new code.
- A window being "hidden" reaches the shell only as focus loss. The bridge's `onFocusChanged` gives `tauri://blur`, and `isFocused()` gives `false` on the 10 s refresh (`controller.ts:66-83`). Presence then carries `focused: false`, and C10's core rule posts. No `document.visibilitychange` listener is added: C10's rule needs focus, not visibility, and a second source could disagree with the native one.
- Alternative: let C16 compose the controller (as `notifications/README.md:1-5` first planned). Rejected by the owner's 2026-12-14 decision: C16 owns no shell path.

### D3. Activation is a small external store read by the frame and by 等你处理

An activation store holds `{ seq: number }`, increments `seq` on each recognised signal, and has `subscribe`/`getSnapshot` for `useSyncExternalStore`. Two readers use it:

1. The frame. `shell-frame-navigation-badge` gives `AppFrame` an optional navigation prop that selects a module when its request changes (today `selectedId` is private, `AppFrame.tsx:32`). `LiveTauriShell` passes the needs-you module id and the activation `seq`. This change does not edit `AppFrame.tsx`; the prop's exact shape is that change's.
   - Alternative rejected: remount `AppFrame` with a new `key`. It would drop every pane's ephemeral state, such as a typed question answer or review checkmarks (C14 D4).
   - Alternative rejected: a `select(id)` method on `ModuleRegistry`. The registry lists modules; selection is frame UI state, and the registry is shared with C19 later.
2. `LanesModule` with `home="needs-you"`. On a new `seq` it sets its route to the list (`LanesModule.tsx:89`) and records a pending selection for that `seq`. Once the `attention` rows come from a fresh snapshot, it resolves the pending selection to the oldest open item, or to none, exactly once. `NeedsYou` then gets `activeAttentionId`, renders the D1 active item (`aria-current="true"`, a 3 px ink bar from the ink token in `lanes.css`, no colour-only cue), focuses the item's list element (`tabIndex=-1`) and calls `scrollIntoView({ block: "nearest" })` with no smooth behaviour. Focus inside another open item makes that item active (D1 interaction table, "List item"). A resolved active item stops being active; nothing auto-advances on activation.
   - The oldest item is chosen by `since`, not by display order. D1 orders by kind first (`needs-you/spec.md` anatomy 2), so the active item can be below an approval. C15's "Click behavior" names the oldest item, so this follows C15; the scroll brings it into view.
   - Focus goes to the list item, not into an approval card. The card's shortcuts are live only while the card is the focused or nothing-focused element (C14 D2, `fb61da59`), so a stray ⌘↩ right after activation cannot allow anything.

The empty state changes from `coreCount === 0 && ordered.length === 0` (`NeedsYou.tsx:289`) to "no item is `open`". This matches C14's "Empty" scenario text and D1's `empty` state. Receipts are not listed when nothing is open (owner decision Q3); they stay visible in lane detail.

### D4. The recognised signal: one Tauri event, no payload

The shell recognises exactly one event, `notification-activated`, delivered to the main window through `listen` (`@tauri-apps/api/event`). The shell registers the listener once in `LiveTauriShell`, before `client.connect()`. It ignores the payload entirely (spec "Activation payload treated as instruction") and recognises no other event name. The emitter is the native side's: C15's helper opens the app (D6 of C15) and the Rust host emits this event; that half is the C15 follow-up `notify-activation-signal` (owner decision Q2).

Cold-launch handshake (lead decision 2026-12-14). On a cold launch the native event fires before the webview listens, and Tauri drops events with no registered listener (`notify-activation-signal/design.md` Context: `event/listener.rs:313-345`). So once the `listen` promise for `notification-activated` resolves, the shell emits `notification-activation-ready` with no payload, exactly once per mount, through `emit` from `@tauri-apps/api/event`. The native side keeps an activation that arrived before readiness pending and re-emits it after the ready event. It also resets readiness when the page starts again, so a reload emits ready again (`notify-activation-signal/design.md` state table: `opened`, `ready_signal`, `page_started`). If the ready emission fails, the shell does not retry. The activation stays pending natively and nothing navigates, which errs toward today's behaviour.

Permissions: none added. `apps/shell/src-tauri/capabilities/default.json` grants `core:default` to the `main` webview only. Per `apps/shell/src-tauri/gen/schemas/acl-manifests.json`, `core:default` includes `core:event:default`, which is `allow-listen`, `allow-unlisten`, `allow-emit` and `allow-emit-to`. So both `listen` and `emit` are already allowed, and only `main` can emit the ready event.

Alternatives:
- A pull command (`notification_activation_take`) that returns a pending activation once. It is robust for cold start, but it adds an IPC command, an `allow-…` permission and an audit allowlist entry in C4 files. The lead chose the event handshake above, which needs no new permission.
- An item id in the payload for per-item deep links. Rejected: C15's helper knows no item at click time (C15 D6, D8: the helper holds no state), and the payload would become an injection surface.
- A URL scheme (S5b). It is absent from the product (C15 D6) and would register a system-wide handler.

### D5. Tests at the composition boundary

Behaviour is proven on `LiveTauriShell` itself, reached in the catalogue build when `window.isTauri` is set (`App.tsx:293-296`; the pattern of `connection.spec.ts` "LiveTauriShell wiring"). The specs extend the shim of `apps/shell/test/lanes/work-surfaces-flow.spec.ts` with `plugin:window|is_focused`, `plugin:window|set_badge_label`, and `plugin:event|listen`/`unlisten`, which store handler ids so the test can emit `tauri://focus`, `tauri://blur` and `notification-activated`. Unit tests cover the pure parts with `renderToStaticMarkup` and fakes, as `apps/shell/test/lanes/route.test.ts` does. Every new test is written first and must fail on the current code: today there is no 派发, no presence frame, and no navigation.

## Risks / Trade-offs

- [`core-repo-onboarding` not merged: the `repos` topic is empty (`serve.ts:107`; no `repo.add` handler)] → tasks 1.1, 1.2 and 1.4 land and are proven with a fake source; task 1.3 waits.
- [`notify-activation-signal` not merged] → the shell half is proven over the shim; an ordinary launch is unchanged and tested. A real banner click lands on 等你处理 (order 10) with nothing active.
- [Activation switches the destination while the owner types in another pane] → it is the same unmount as clicking the rail tile today. It happens only after the owner clicked a notification, so it is the owner's own navigation.
- [Presence lags the screen by one render] → C10's rule errs towards posting (C10 design risks); this change adds no lag beyond React's effect timing.
- [`shell-frame-navigation-badge` not merged] → tasks 2.4 and 3.3 wait. Without the badge capability the controller reports its sync error string, and presence is unaffected.
- [Ink bar contrast] → it is checked by the existing non-text contrast spec (task 3.6), using the same ink token D1 uses.

## Migration Plan

No data migration. Rollback is reverting the commits: the props are optional and the demo compositions keep their own sources. Archive order: C14 first, then this change (its delta modifies C14 requirements; `openspec validate` reports that archive refuses it otherwise).
