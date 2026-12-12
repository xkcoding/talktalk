# Tasks: core-daemon-lifecycle (C6)

Isolation: tests follow ADR 0003 §2.4 (temp HOME, injected ports, no wall clock). Only task 3.1 runs
real `launchctl`, and only with `TT_REAL_LAUNCHD=1`.

## 1. Core side (`apps/core/src/main.ts`, `apps/core/src/daemon/**`, stub `apps/core/src/modules.ts`)

- [x] 1.1 Add the `CoreModule` port, an empty `modules.ts` registry (stub; C16 takes the file over) and `main.ts` argv dispatch (`serve`, `--version`, `lane-host`, `tt`, `lanes stop-all` wired to C7's entry functions); `--version` prints one JSON line with `coreVersion` and `protocolMajor`. Verify: `bun test apps/core/src/daemon/argv.test.ts` passes and covers `--version` output shape and unknown subcommands exiting non-zero.
- [x] 1.2 Single-instance lock (`flock` on `run/core.lock`, loser exits 0 before opening the store or socket, stale socket removed by the winner only). Verify: `bun test apps/core/src/daemon/instance.test.ts` with titles naming INV-DAEMON-002, covering two concurrent starts, manual run beside a running core, and a crashed instance.
- [x] 1.3 Settings module: schema, file mode 0600, validation (absolute, no `..`, existing directory, not world-writable; proxy without user information), atomic write, `childEnv(settings)` returning only PATH and proxy variables. Verify: `bun test apps/core/src/daemon/settings.test.ts` (table-driven valid and invalid inputs, INV-DAEMON-003 in titles).
- [x] 1.4 Startup sequence and graceful shutdown (order: lock, settings, store and integrity, `recovery.run`, modules, socket; drain bound; `unavailable` rejection while shutting down; exit 0). Verify: `bun test apps/core/src/daemon/lifecycle.test.ts` using fake store, recovery and transport ports; covers corrupt database, empty module list, drain complete, drain bound reached with a `once` row left `in_flight`, and command during shutdown.
- [x] 1.5 Structured logger with rotation, total cap, redaction of free text and a start-time cap for the launchd file. Verify: `bun test apps/core/src/daemon/log.test.ts` (rotation, cap, secret-pattern redaction, no owner token) with a fake clock and temp directory.
- [x] 1.6 Name each of INV-DAEMON-001..005 in at least one test title (Rust tests carry the id in the test name too). Verify: `bun test packages/protocol/test/invariant-registry.test.ts` finds every id referenced by these tests registered and every registered INV-DAEMON id tested (requires C0 to have registered them from this spec).

## 2. Shell host side (`apps/shell/src-tauri/src/daemon/**`)

- [x] 2.1 Pure plist renderer and golden test for the contract (keys, `ProcessType`, `KeepAlive`, `AbandonProcessGroup`, no `EnvironmentVariables`, deterministic bytes). Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::plist`.
- [x] 2.2 `LaunchctlPort` trait, real adapter (absolute `/bin/launchctl`, output filtered to the app's label, no other app's items logged) and in-memory fake. Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::port` including a test that a captured multi-app `print` fixture yields only our label.
- [x] 2.3 Install-or-repair state machine over the port: fresh, in sync and loaded, in sync not loaded, app moved, bootout timeout, foreign label. Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::install` with a write counter proving INV-DAEMON-001.
- [x] 2.4 Update (SIGTERM, bounded wait, `kickstart`, fallback `kickstart -k` with `forced`), start, stop, uninstall (running-lane list, owner confirmation, bootout, `talktalk-core lanes stop-all`, plist removal; declined confirmation changes nothing) and status parsing from a scrubbed real `launchctl print` fixture. Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::ops` including uninstall cases with zero and two running lanes against a fake core binary that records the `lanes stop-all` call.
- [x] 2.5 Login-shell PATH detection with a bounded run and kill on timeout, returning a proposal only. Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::detect` using a fake shell executable that exits, prints junk, and hangs.
- [x] 2.6 Version comparator and the persisted attempt record (one automatic update per version pair; banner cases for newer core, failed restart and protocol major mismatch). Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::version` (INV-DAEMON-005 in titles).
- [x] 2.7 Add the one declared line `daemon::register(builder)` to the C4-owned `main.rs` (no other edit to that file) and a short operations note in `apps/shell/src-tauri/src/daemon/README.md` (commands, files, what the owner sees). Verify: `cargo clippy --all-targets --locked -- -D warnings` is clean and every command named in the note exists (`rg "fn (install_or_repair|update|start|stop|uninstall|status|detect_path|version_check)" apps/shell/src-tauri/src/daemon` lists all eight).

## 3. Real launchd and login behaviour (opt-in)

- [ ] 3.1 Real-launchd contract test using a unique test label and a temp plist: crash relaunch after SIGKILL, requested stop stays stopped, `kill SIGTERM` reaches the core, minimal inherited environment versus settings-built child environment, detached child survives stop, update and SIGKILL, zero plist writes across 20 update cycles, and a detached `setsid` child that survives `bootout` is stopped by `lanes stop-all`. manual: the owner runs the following once from the repository root in a macOS GUI session. Registering the test job leaves a macOS background-item record even after cleanup (S3b §10.6).
  1. Build the native test harness with `cargo test --locked -p talktalk-shell --lib --no-run`.
  2. Run `TT_REAL_LAUNCHD=1 bun test apps/core/src/daemon/real-launchd.test.ts`. Keep the opt-in scoped to this command.
  3. Require exit 0 and the real contract test to pass. Record the reported graceful and forced update counts (sum 20). Confirm SIGKILL recovery, requested SIGTERM exit 0, zero plist writes and the setsid lane stopped after bootout. The default opt-in refusal test does not count.
- [ ] 3.2 Login-time start. manual: the owner checks one fresh login with the bundled app installed.
  1. Launch the installed app once to install its LaunchAgent. Quit the shell without stopping or uninstalling the core. Log out with automatic reopening of windows disabled, then log back in.
  2. Before opening talktalk, set `label=dev.talktalk.shell.core` for release or `label=dev.talktalk.shell.dev.core` for debug. Run `launchctl print "gui/$UID/$label" | grep -E '^[[:space:]]*state = running$'` in Terminal.
  3. Require a matching `state = running` line. Record the build, label, observed state and number of talktalk background-item notifications during login (including zero). Keep the task open on failure. Do not share unfiltered launchctl output.

## 4. Integration

- [x] 4.1 End-to-end of the owner-visible loop with the compiled core and fake ports: install, kill core, shell sees disconnect and reconnect with a fresh snapshot, update with a new `coreVersion`. Verify: `bun test apps/core/src/daemon/e2e-lifecycle.test.ts` (compiled binary built by `bun run --cwd=apps/core build`).
- [x] 4.2 Acceptance test that prints the six metrics of the spec (plist writes over 40 cycles, serving processes over 20 starts, lane stand-ins alive, repaired exits, foreign environment keys, automatic updates per pair) using the fake port. Verify: `bun test apps/core/src/daemon/acceptance.test.ts` passes and its output lists the six numbers; the PR description quotes them.
- [ ] 4.3 Final gates. Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0.
