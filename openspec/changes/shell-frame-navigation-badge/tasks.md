# Tasks: shell-frame-navigation-badge

Owned paths: `apps/shell/src/app/AppFrame.tsx`, `apps/shell/src/app/FrameDemo.tsx` (one new demo mode), `apps/shell/src-tauri/capabilities/default.json`, `apps/shell/src-tauri/src/main.rs` (one registration line and `acl_tests` only), `apps/shell/test/capabilities-csp.test.ts`, new `apps/shell/test/app/frame-navigation.test.ts` and `apps/shell/test/frame-navigation.spec.ts`. No other path. In particular, no `App.tsx`, `lanes/**`, `notifications/**`, `src-tauri/src/notifier/**`, other Rust source or C16 path.

Dependency: task group 3 starts only after `notify-activation-signal` task 3.3 has merged (`apps/shell/src-tauri/src/notifier/activation.rs` with `register`). Groups 1 and 2 are independent.

Red-first (AGENTS R11): each new or extended test is committed failing against the current code before the code that makes it pass, and the failure is quoted in the PR. Never run a baseline spec with `--update-snapshots` in this change.

## 1. Navigation request on AppFrame

- [x] 1.1 Write `apps/shell/test/app/frame-navigation.test.ts` against the pure selection function of design D1: no request leaves the state unchanged; an unapplied seq for a registered id selects it and records the seq; the same seq again changes nothing even after the selection moved; seq n+1 for the same id selects it again; an unknown id keeps the selection and records the seq. Add `renderToStaticMarkup` cases: with a request for the second module at first render, the second tile carries `aria-current="page"`; without the prop, the markup equals the markup rendered with the prop explicitly `undefined`. It must fail before 1.3 because the export does not exist. Verify: `bun test apps/shell/test/app/frame-navigation.test.ts`
- [x] 1.2 Add demo mode `frame-navigate` to `apps/shell/src/app/FrameDemo.tsx` (two modules as in `one-module`, the first pane holding a focusable button; a dev-only `window.__TALKTALK_FRAME_NAV__.navigate(id)` that issues the next seq, removed on unmount), and write `apps/shell/test/frame-navigation.spec.ts`. The spec installs a recording `__TAURI_INTERNALS__.invoke` with `addInitScript`, marks the page and the `app-frame` element, then asserts: navigate to the second module selects its tile (`aria-current`, `data-selected`), shows its title and pane, keeps both markers, and records zero IPC invocations; a rail click on the first tile followed by a re-render with the same seq keeps the first; a second navigate to the same id selects it again; an unknown id changes nothing; with focus on the pane button, navigation leaves focus on the selected tile, not `body`. It must fail before 1.3 because the frame ignores the prop. Verify: `bunx playwright test -c apps/shell/playwright.config.ts frame-navigation`
- [x] 1.3 Implement the optional `navigate` prop in `apps/shell/src/app/AppFrame.tsx` (design D1 and D2): the pure function, the render-time adjustment, the `useState` initialiser for a request present at mount, and the focus fallback effect. No CSS, token or motion change. Verify: `bun test apps/shell/test/app/frame-navigation.test.ts apps/shell/test/copy.test.ts` and `bunx playwright test -c apps/shell/playwright.config.ts frame-navigation`
- [x] 1.4 Prove the default path and the visuals unchanged (design D3). Verify: `bunx playwright test -c apps/shell/playwright.config.ts frame shell baseline motion` and `git diff --exit-code -- apps/shell/test/baseline` both exit 0
- [x] 1.5 The demo stays out of release builds and the frame keeps its design discipline. Verify: `bun test apps/shell/test/release-routes.test.ts apps/shell/test/design-lint.test.ts` and `bun run --cwd=design verify`

## 2. Dock badge permission

- [x] 2.1 Extend `apps/shell/test/capabilities-csp.test.ts` (design D5): split the allowlist into `CORE_PERMISSIONS` (`core:default`, `core:window:allow-set-badge-label`) and the app command permissions, and make the exact-set equality use both; assert the main capability grants every core permission; move the scope check into a pure helper that inspects every permission, with fixtures that must be rejected (the badge permission under `windows: ["main"]`; `core:window:allow-set-badge-count`; `core:window:default`). It must fail before 2.3: the main capability does not grant the badge permission, and the old scope check accepts the `windows` fixture. Verify: `bun test apps/shell/test/capabilities-csp.test.ts`
- [x] 2.2 Extend `main.rs` `acl_tests` with the compiled-ACL badge case (design D7): `plugin:window|set_badge_label` resolves for (`main`, `main`) and not for (`other`, `other`) or (`main`, `secondary`); `plugin:window|set_badge_count` does not resolve for (`main`, `main`). It must fail before 2.3, because the label command is not granted. Verify: `cargo nextest run --profile ci -p talktalk-shell acl_tests`
- [x] 2.3 Add `core:window:allow-set-badge-label` to `apps/shell/src-tauri/capabilities/default.json`. Keep `webviews: ["main"]` and no `windows`, and name the Dock badge in its description. Verify: `bun test apps/shell/test/capabilities-csp.test.ts apps/shell/src/notifications` and `cargo nextest run --profile ci -p talktalk-shell acl_tests`
- [x] 2.4 Check that the identifier matches the pinned Tauri: the lock file must pin tauri 2.13.0, and the Tauri build script rejects an unknown permission identifier, so a clean build proves the identifier resolves. Verify: `grep -A1 '^name = "tauri"$' Cargo.lock | grep -qx 'version = "2.13.0"'` and `cargo build -p talktalk-shell --locked`
- [x] 2.5 manual: with the owner's permission to run the app, build and launch the shell with the core running and one open attention item. Check that the Dock tile shows `1`, that it clears when the item is answered, and that the shell shows no 「通知状态未能同步，请重试。」. Record the result in the PR. This needs `shell-dispatch-and-activation` task 2.3 (controller created in the live shell); until that lands, record "deferred to shell-dispatch-and-activation 2.3". **Result:** deferred to shell-dispatch-and-activation 2.3 (no live controller yet, app not launched).

## 3. Activation plugin registration (after `notify-activation-signal` 3.3)

- [x] 3.1 Add a structural test to `apps/shell/test/capabilities-csp.test.ts` (design D6): `main.rs` contains `notifier::activation::register(builder)` exactly once, after `tauri::Builder::default()`, before `builder.run(`, and with no closure opener between the builder chain and the call. Add fixtures that must be rejected: the line missing, duplicated, inside a setup closure, and after `run`. It must fail before 3.2 because the line is absent. Verify: `bun test apps/shell/test/capabilities-csp.test.ts`
- [x] 3.2 Add `let builder = notifier::activation::register(builder);` to `apps/shell/src-tauri/src/main.rs` directly after `daemon::register(builder)`, with no other `main.rs` change. Verify: `bun test apps/shell/test/capabilities-csp.test.ts` and `cargo clippy -p talktalk-shell --all-targets --locked -- -D warnings` and `cargo nextest run --profile ci -p talktalk-shell`
- [x] 3.3 The registration leaves the frame visuals unchanged (design D3). Verify: `bunx playwright test -c apps/shell/playwright.config.ts frame shell baseline` and `git diff --exit-code -- apps/shell/test/baseline` both exit 0

## 4. Gates

- [x] 4.1 Final gate: paste both outputs in the PR (AGENTS R6, R9). Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0

## Workflow follow-up

- `notify-activation-signal` task 3.5 is satisfied by task 3.2 here; its end-to-end click check (its task 4.1) is where a real cold-launch click is proven.
- The lead updates `shell-dispatch-and-activation`: its tasks 2.4 and 3.3 and owner question Q4 become a dependency on this change instead of declared exceptions to C4 files.
- After this change and `shell-dispatch-and-activation` have merged, C16 reruns its tasks 4.4 (`bunx playwright test -c e2e/slice1/playwright.config.ts notifications`) and 8.1 (`bun run e2e:slice1 --grep notification-activation`).

## 5. Independent review fixes

- [x] 5.1 MED-1 Ignore stale and duplicate navigation sequences after a rail choice. Verify `bun test apps/shell/test/app/frame-navigation.test.ts`.
- [x] 5.2 MED-2 Require explicit local-only capabilities without any remote key, including the main Dock label grant. Verify `bun test apps/shell/test/capabilities-csp.test.ts` and `cargo nextest run --profile ci -p talktalk-shell acl_tests`.
- [x] 5.3 LOW-1 Cover render-time selection updates and lost-focus recovery with Bun unit tests. Verify `bun test apps/shell/test/app/frame-navigation.test.ts`.
- [x] 5.4 LOW-2 Restrict navigation requests to typed destination IDs and retain runtime registry checks. Verify `bunx tsc --noEmit -p apps/shell/tsconfig.node.json` and `bun test apps/shell/test/app/frame-navigation.test.ts`.
- [x] 5.5 LOW-3 Focus the demo button only on mount and preserve rail focus on rerender. Verify `bunx playwright test -c apps/shell/playwright.config.ts frame-navigation.spec.ts`, then `openspec validate --all --strict` and `bun run check:fast`.
