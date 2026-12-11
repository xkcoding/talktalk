# Tasks: shell-foundation (C4)

Owned paths: `apps/shell/src/{app,status,transport,icons,theme}/**`, `apps/shell/src-tauri/src/channel/**`, `apps/shell/src-tauri/src/main.rs`, `apps/shell/src-tauri/tauri.conf.json` and `apps/shell/src-tauri/capabilities/**`, and the scan-root line in `design/scripts/lint.ts` (overview §11.2), tests under `apps/shell/test/**` except the module directories owned by C10 (`notifications/`) and C14 (`lanes/`, `review/`, `approval/`, `settings/`) and `apps/shell/src-tauri/tests/**`. Declared exceptions inside C4's files (overview §11.2): C6 adds one `daemon::register` line to `main.rs` (and the permission entries for its commands in `capabilities/`); C15 adds one notifier command registration line to `main.rs`, its permission entry, and one `bundle.macOS.files` entry in `tauri.conf.json` for the nested notifier helper. No new rule in `scripts/lint-rules/**` (design.md D9). Isolation per ADR 0003 §2.4: the preload applies (`bun test`), no real core, no real Keychain, injected clock. Commands run from the repo root; Rust commands use `~/.cargo/bin/cargo` (LESSONS: rustup proxies first).

Blocked on C0 (merged): tasks 2.x, 3.x, 4.x need the wire schemas, error table and `StatusKey` enum.

## 1. Gates on product code

- [x] 1.1 Wire `apps/shell` to the generated design outputs (`theme.css`, `tokens.css`, `motion.ts`, `status.ts`, `icons.ts`) by import, with no copies. Verify: `bun --cwd=apps/shell run build` succeeds and `grep -rE "^(\s*)#[0-9a-fA-F]{3,8}\b" apps/shell/src` finds nothing outside `theme/`.
- [x] 1.2 Add a Playwright WebKit project for `apps/shell` (1280x900, 2x, serves the production build). Verify: `bunx playwright test -c apps/shell/playwright.config.ts --list` lists the projects `webkit`.
- [x] 1.3 Point the design lint scan at `apps/shell/src` with one scan-root line in `design/scripts/lint.ts` (D9). Verify: add a fixture file `apps/shell/test/fixtures/lint-bad.tsx` containing a hex colour, a `<Spinner>`, a raw `<svg>` and a literal 正在发送; `bun --cwd=design run lint -- --root=../apps/shell/test/fixtures` reports `raw-color`, `status-primitive`, `icon-source`, `status-literal`; `bun --cwd=design run lint` is clean for `apps/shell/src`.
- [x] 1.4 Port the contrast spec to the product (`apps/shell/test/contrast.spec.ts`, status aliases on every surface, text 4.5:1, glyph and focus 3:1, both schemes). Verify: `bunx playwright test -c apps/shell/playwright.config.ts contrast` passes and fails when a token pair in `theme/` is changed to a failing value (run once with the bad value, quote the failure in the PR).

## 2. Owner-channel bridge (Rust host)

- [x] 2.1 Implement the frame types from the C0 schema and the host state machine (connect, hello, welcome, reconnect with backoff, token re-read per connect) in `apps/shell/src-tauri/src/channel/`. Verify: `~/.cargo/bin/cargo nextest run -p talktalk-shell channel::` passes against a fake owner socket in a short temp dir.
- [x] 2.2 Tauri commands `channel_connect`, `channel_subscribe`, `channel_command`, `channel_close` and the downstream `Channel`; validate every frame in both directions. Verify: cargo tests send an unknown command, a malformed frame and an oversize frame and assert no bytes reach the socket and a typed error returns.
- [x] 2.3 Socket path length check and missing control directory handling (no creation). Verify: cargo tests for a 104-byte path and a missing directory assert `socket_path_too_long` and `core_not_installed` and that no file was created.
- [x] 2.4 Capabilities and CSP: allow only the channel commands and the core-control port; CSP `connect-src` limited to `'self' ipc:`. Verify: a test parses `apps/shell/src-tauri/capabilities/*.json` and `tauri.conf.json` and fails on any shell, fs, process or opener permission or any other connect source; `~/.cargo/bin/cargo clippy -p talktalk-shell --all-targets --locked -- -D warnings` is clean.
- [x] 2.5 Token isolation test (INV-SHELL-001): run the bridge against the fake socket, capture every IPC payload and the built frontend, assert the token bytes, token path and socket path never appear. Verify: `bun test apps/shell/test/token-isolation.test.ts` (reads the Rust test's captured payload file) and `bun run build` output scanned by the same test.

## 3. Client state and commands (TypeScript)

- [x] 3.0 Implement the visible subjects registry (`registerVisibleItems`, focus, read-only store) under `apps/shell/src/app/`. Verify: `bun test apps/shell/test/app/visible-subjects.test.ts` covers register, unmount release, overlapping panes and the empty set.
- [x] 3.1 Implement the snapshot/change reducer (`seq`, `version`, gap detection, wholesale replace on snapshot). Verify: `bun test apps/shell/test/transport/reducer.test.ts` covers live change, duplicate, reorder, gap (re-subscribe) and rollback invisibility, with property tests (fast-check, fixed seeds) that the final rows equal the last snapshot plus applied changes.
- [x] 3.2 Implement `CommandClient` (stable `commandId` from an injected IdGen, pending map, resend once on reconnect, busy control state, typed error mapping). Verify: `bun test apps/shell/test/transport/command-client.test.ts` including 50 generated flap sequences against a fake core that counts accepted ids: duplicates 0, lost 0, new ids 0 (INV-SHELL-002).
- [x] 3.3 Implement the `core.*` connection reducer with the 1 s banner delay (`showAfterMs`), version handshake outcome and stale derivation, driven by an injected Clock. Verify: `bun test apps/shell/test/transport/connection.test.ts` covers restore under 1 s (no banner), 1 s (banner), failure (disconnected), major mismatch (no subscribe, no command sent).
- [x] 3.4 Define the `CoreControl` port and the default adapter calling the Tauri command `core_kickstart`; unavailable command makes 启动 inactive with the reason. Verify: `bun test apps/shell/test/transport/core-control.test.ts` with a fake that answers ok, error and `unknown_command`.
- [x] 3.5 `channel` fake for tests built on `mockIPC` and the shared golden transcripts. Verify: the same transcripts used by task 2.1 produce identical TS client state; `bun test apps/shell/test/transport/transcripts.test.ts`.

## 4. State and icon components

- [x] 4.1 Port `StatusIndicator`, `RiskChip`, `CountBadge`, `StatusCapsule` from `design/prototypes/heroui/src/status/` with closed props, reading the generated registry; port `<Icon>` and `useConfirm`. Verify: `bun run typecheck` fails on a fixture passing `color`, `icon`, `label` or `className` to `StatusIndicator`; `bun test apps/shell/test/status` covers the 15 s sending label, the 60 s freeze, aggregation order and the 400 ms morph budget.
- [x] 4.2 Reduced-motion behaviour (spinner breathes, morphs jump, no travel). Verify: `bunx playwright test -c apps/shell/playwright.config.ts motion` asserts under `reducedMotion: "reduce"` that only opacity animates and the glyph path changes in one write.
- [x] 4.3 Lint fixtures for the new product scan (task 1.3) all fail as expected and the real sources pass. Verify: `bun run lint && bun --cwd=design run lint`.

## 5. Frame, banner, stale presentation, copy

- [x] 5.1 App frame, title bar, rail, content pane, banner slot per pane, module registry, first-launch empty state with the voice.md poem. Verify: `bunx playwright test -c apps/shell/playwright.config.ts frame` for no-module, one-module, unknown-icon refusal and resize cases.
- [x] 5.2 Banner host (one per pane, highest priority wins, `role="alert"` for errors, one polite live region) and stale stamp `更新于 hh:mm` with inactive-but-focusable actions. Verify: `bunx playwright test -c apps/shell/playwright.config.ts connection` drives the fake channel through connect, flap, disconnect, recover and asserts banner, stamp, `aria-disabled` and that no toast exists.
- [x] 5.3 Copy test over every frame and catalogue state (voice.md rules, internal-term list). Verify: `bun test apps/shell/test/copy.test.ts` fails on a fixture string containing an English sentence, a missing half-width space, a straight quote and the word “outbox”.

## 6. State catalogue and baselines

- [ ] 6.1 Product state catalogue route behind `VITE_CATALOGUE`, rendering every registry state in every allowed placement, kind legend, risk tiers, timing rules and transition player. Verify: `bun test apps/shell/test/catalogue-coverage.test.ts` asserts coverage equals `status.json` (and equals the protocol key set once C0 exists; INV-SHELL-005).
- [ ] 6.2 Release build excludes the catalogue. Verify: `bun --cwd=apps/shell run build` then `bun test apps/shell/test/release-routes.test.ts`.
- [ ] 6.3 Baselines light, dark, reduced motion for the catalogue and each frame state, plus the design-baseline comparison with the named tolerance. Verify: `bunx playwright test -c apps/shell/playwright.config.ts baseline --update-snapshots` once, then `bunx playwright test -c apps/shell/playwright.config.ts baseline` passes; the diff gallery against `design/prototypes/heroui/baseline/states/` is attached to the PR for the owner (manual: owner looks at the gallery and confirms or rejects).

## 7. Integration

- [ ] 7.1 Dependency boundaries: the shell imports only `@talktalk/protocol` for the core. Verify: `bun run deps:check`.
- [ ] 7.2 Record the G1 evidence table in the PR: the `design/system/screen-checklist.md` rows for the frame (states drawn, baselines, commands). Verify: `manual:` reviewer checks the table lists every row of `design/system/screen-checklist.md` as drawn or `n/a` with a reason.
- [ ] 7.3 `manual:` smoke on the built app (`bun --cwd=apps/shell run tauri build --debug`) against a hand-started core or the fake owner socket: the window opens, the banner shows 核心未运行 with 启动 when nothing listens, and DevTools shows no network request. The human checks the three observations and records them in the PR.
- [ ] 7.4 Run the full gate. Verify: `openspec validate --all --strict` and `bun run check:fast`; paste both outputs in the PR (AGENTS R6).
