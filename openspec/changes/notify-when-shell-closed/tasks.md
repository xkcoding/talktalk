# Tasks: notify-when-shell-closed (C15)

Tests follow ADR 0003 §2.4: the core-side notifier is tested with fake ports (clock, client registry,
claim store, path); macOS behaviour is measured by the acceptance run in group 5, because it cannot be
asserted in an isolated unit test. Groups 3 and 4 are alternatives: task 1.1 keeps one and removes the
other.

## 1. Path selection (blocks everything else)

- [ ] 1.1 Read the S5 report (the spike S5 report under `spikes/`, once it exists), apply the selection rule of the spec, write the chosen path and the report section into `design.md` D1, and delete the group of the path not chosen from this `tasks.md`, `design.md` and the spec in the same commit. Verify: `openspec validate notify-when-shell-closed --strict` passes and `rg "not yet decided" openspec/changes/notify-when-shell-closed` finds nothing.

## 2. Core-side notifier (`apps/core/src/attention/closed-shell/**`)

- [ ] 2.1 Notifier state machine: trigger on pending candidates with no shell client, grace period, claim as `closed-shell`, attempt bound, recorded reasons, expiry handling. Verify: `bun test apps/core/src/attention/closed-shell/notifier.test.ts` using fake clock, client registry and claim store (cases: shell closed, shell connects in grace, entity left state, shell running but disconnected, lease lapse, three failures, permission denied; INV-CLOSED-003, INV-NOTIFY-004).
- [ ] 2.2 `ClosedShellNotifier` adapter: executable resolution from the core's own path, bundle-identifier and signature check, absolute-path `open` or helper run, timeout and kill. Verify: `bun test apps/core/src/attention/closed-shell/adapter.test.ts` with a fake runner (missing executable, wrong identifier, hung start, exit status mapping).
- [ ] 2.3 Race test with the shell poster: both pollers act on one candidate under the deterministic scheduler. Verify: `bun test apps/core/src/attention/closed-shell/race.test.ts` asserting exactly one post across 1,000 explored interleavings.

## 3. Path (b): notify-only shell (`apps/shell/src-tauri/src/notify/**`) — remove if (d) is chosen

- [ ] 3.1 `--notify-only` startup mode: no window created, `Accessory` activation policy, `hello` with mode, command restriction to claim and report, post, idle exit, switch to normal mode on owner activation. Verify: `cargo nextest run --profile ci -p talktalk-shell notify::` for argument parsing, the command filter and the exit rule (pure logic), plus `cargo clippy --all-targets --locked -- -D warnings`.
- [ ] 3.2 Posting API with identifier support, shared with the open-shell poster where possible. manual: post two candidates with one identifier from a built app and confirm one banner; record the API used in the PR.

## 4. Path (d): notifier helper app (`apps/notifier/**`) — remove if (b) is chosen

- [ ] 4.1 Helper crate: argv parsing (identifier, title, body), UserNotifications post, exit status contract, click handler that opens the main app. Verify: `cargo nextest run --profile ci -p talktalk-notifier` for argument parsing and status mapping, plus `cargo clippy --all-targets --locked -- -D warnings`.
- [ ] 4.2 Bundle placement through `bundle.macOS.files` and signing order (helper signed before the app). Verify: on a built app, `codesign --verify --strict --deep "<App>.app"` exits 0 and `codesign -dv --verbose=2 "<App>.app/Contents/Helpers/Notifier.app" 2>&1 | rg "Identifier=<bundle-id>.notifier"` matches (record both outputs in the PR).
- [ ] 4.3 Helper isolation probe (no owner token, no socket, no control-directory read). Verify: `bun test apps/notifier/test/isolation.test.ts` with the sandbox probe from the testkit, guarded by `TT_REAL_SANDBOX=1`.

## 5. Acceptance run on a built app

- [ ] 5.1 Closed-shell acceptance harness: for 20 trials with the shell closed, trigger a candidate, record frontmost application before and after, windows created, Dock state, prompts, latency and duplicates (including 20 shell-start races); print the counts of the spec's metrics. Verify: `bun apps/core/src/attention/closed-shell/acceptance.ts --trials 20` exits 0 and prints the numbers; the PR quotes them.
- [ ] 5.2 Attribution, first-use approval and click behaviour. manual: the owner confirms from screenshots that name and icon are the app's in 20 of 20 trials, that the first post asked for permission once and later posts asked for nothing, and that a click shows the queue.
- [ ] 5.3 Failure injection: revoke permission, remove the executable, block notifications. Verify: `bun apps/core/src/attention/closed-shell/acceptance.ts --failures` prints a recorded reason, at most three attempts, and the item still in the needs-you count for each case.

## 6. Gates

- [ ] 6.1 Name INV-CLOSED-001..003 in test titles. Verify: `bun test packages/protocol/test/invariant-registry.test.ts` (after C0 registers them from this spec).
- [ ] 6.2 Final gates. Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0.
