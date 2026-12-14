# Tasks: core-daemon-lifecycle (C6)

Isolation: tests follow ADR 0003 §2.4 (temp HOME, injected ports, no wall clock). Only task 3.1 runs
real `launchctl`, and only with `TT_REAL_LAUNCHD=1`.

## 1. Core side (`apps/core/src/main.ts`, `apps/core/src/daemon/**`, stub `apps/core/src/modules.ts`)

- [x] 1.1 Add the `CoreModule` port, an empty `modules.ts` registry (stub; C16 takes the file over) and `main.ts` argv dispatch (`serve`, `--version`, `lane-host`, `tt`, `lanes stop-all` wired to C7's entry functions); `--version` prints one JSON line with `coreVersion` and `protocolMajor`. Verify: `bun test apps/core/src/daemon/argv.test.ts` passes and covers `--version` output shape and unknown subcommands exiting non-zero.
- [x] 1.2 Single-instance lock (`flock` on `run/core.lock`, loser exits before opening the store or socket, exit 0 only for a confirmed launchd holder per 6.4, stale socket removed by the winner only). Verify: `bun test apps/core/src/daemon/instance.test.ts` with titles naming INV-DAEMON-002, covering two concurrent starts, manual run beside a running core, and a crashed instance.
- [x] 1.3 Settings module: schema, file mode 0600, validation (absolute, no `..`, existing directory, not world-writable; proxy without user information), atomic write, `childEnv(settings)` returning only PATH and proxy variables. Verify: `bun test apps/core/src/daemon/settings.test.ts` (table-driven valid and invalid inputs, INV-DAEMON-003 in titles).
- [x] 1.4 Startup sequence and graceful shutdown (order: lock, settings, store and integrity, `recovery.run`, modules, socket; drain bound; `unavailable` rejection while shutting down; exit 0). Verify: `bun test apps/core/src/daemon/lifecycle.test.ts` using fake store, recovery and transport ports; covers corrupt database, empty module list, drain complete, drain bound reached with a `once` row left `in_flight`, and command during shutdown.
- [x] 1.5 Structured logger with rotation, total cap, redaction of free text and a start-time cap for the launchd file. Verify: `bun test apps/core/src/daemon/log.test.ts` (rotation, cap, secret-pattern redaction, no owner token) with a fake clock and temp directory.
- [x] 1.6 Name each of INV-DAEMON-001..005 in at least one test title (Rust tests carry the id in the test name too). Verify: `bun test packages/protocol/test/invariant-registry.test.ts` finds every id referenced by these tests registered and every registered INV-DAEMON id tested (requires C0 to have registered them from this spec).

## 2. Shell host side (`apps/shell/src-tauri/src/daemon/**`)

- [x] 2.1 Pure plist renderer and golden test for the contract (keys, `ProcessType`, `KeepAlive`, `AbandonProcessGroup`, no `EnvironmentVariables`, deterministic bytes). Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::plist`.
- [x] 2.2 `LaunchctlPort` trait, real adapter (absolute `/bin/launchctl`, output filtered to the app's label, no other app's items logged) and in-memory fake. Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::port` including a test that a reconstructed multi-app `print` fixture using S3b excerpt values and synthetic neighbors yields only our label.
- [x] 2.3 Install-or-repair state machine over the port: fresh, in sync and loaded, in sync not loaded, app moved, bootout timeout, foreign label. Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::install` with a write counter proving INV-DAEMON-001.
- [x] 2.4 Update (SIGTERM, bounded wait, `kickstart`, fallback `kickstart -k` with `forced`), start, stop, uninstall (running-lane list, owner confirmation, bootout, `talktalk-core lanes stop-all`, plist removal; declined confirmation changes nothing) and status parsing from the reconstructed S3b `launchctl print` fixture. Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::ops` including uninstall cases with zero and two running lanes against a fake core binary that records the `lanes stop-all` call.
- [x] 2.5 Login-shell PATH detection with a bounded run and kill on timeout, returning a proposal only. Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::detect` using a fake shell executable that exits, prints junk, and hangs.
- [x] 2.6 Version comparator and the persisted attempt record (one automatic update per version pair; banner cases for newer core, failed restart and protocol major mismatch). Verify: `cargo nextest run --profile ci -p talktalk-shell daemon::version` (INV-DAEMON-005 in titles).
- [x] 2.7 Add `daemon::register(builder)` to the C4-owned `main.rs` and a short operations note in `apps/shell/src-tauri/src/daemon/README.md` (commands, files, what the owner sees). Verify: `cargo clippy --all-targets --locked -- -D warnings` is clean and every command named in the note exists (`rg "fn (install_or_repair|update|start|stop|uninstall|status|detect_path|version_check)" apps/shell/src-tauri/src/daemon` lists all eight).

Lead-approved deviation for 2.7. C4 has a single invoke handler. Extend the handler list and compiled ACL test in `main.rs`, the build manifest, main-only capability and ACL audit. Keep the four channel commands. Observe the trusted welcome in `channel/commands.rs` for the native version check.

## 3. Real launchd and login behaviour (opt-in)

- [x] 3.1 Real-launchd contract test using a unique test label and a temp plist: crash relaunch after SIGKILL, requested stop stays stopped, `kill SIGTERM` reaches the core, minimal inherited environment versus settings-built child environment, detached child survives stop, update and SIGKILL, zero plist writes across 20 update cycles, and a detached `setsid` child that survives `bootout` is stopped by `lanes stop-all`. manual: the owner or a delegated lead runs the following once from the repository root in a macOS GUI session. Registering the test job leaves a macOS background-item record even after cleanup (S3b §10.6).
  - On 2026-12-13 the owner delegated this check to the lead, who ran both commands below from this worktree in the owner's macOS GUI session. The harness build exited 0 with rustup's `~/.cargo/bin` first on PATH (Homebrew rustc 1.91.1 cannot build it). The opt-in test exited 0 with 1 pass and 0 failures in 238.35 s.
  - The lead reported SIGKILL recovery, requested SIGTERM exit 0, 20 graceful updates + 0 forced `kickstart -k` updates = 20, 0 plist writes and the setsid lane stopped after bootout. Registration left the documented macOS background-item record. The lead's local log is `/tmp/tt-review/c6-real-launchd.log`.
  - Post-fix verification after 6.1–6.8 (2026-12-13). The lead rebuilt the harness (exit 0) and reran the real launchd contract (exit 0, 1 pass). The lead reported “SIGKILL repaired, requested SIGTERM exited 0, graceful updates 20, forced kickstart -k 0, plist writes 0, setsid lane stopped after bootout”. All 20 updates completed gracefully (20 + 0 = 20). This harness repeats a byte-identical signed probe. Production version advancement is covered separately by 6.6.
  1. Build the native test harness with `cargo test --locked -p talktalk-shell --lib --no-run`.
  2. Run `TT_REAL_LAUNCHD=1 bun test apps/core/src/daemon/real-launchd.test.ts`. Keep the opt-in scoped to this command.
  3. Require exit 0 and the real contract test to pass. Record the reported graceful and forced update counts (sum 20). Confirm SIGKILL recovery, requested SIGTERM exit 0, zero plist writes and the setsid lane stopped after bootout. The default opt-in refusal test does not count.
- [ ] 3.2 Login-time start. manual: the owner checks one fresh login with the bundled app installed.
  - Owner decision (2026-12-13). C6 may merge with this task unchecked. Follow up at the owner's next login using the procedure below. The lead left the active session running. The 3.1 contract does not exercise login-time start.
  1. Launch the installed app once to install its LaunchAgent. Quit the shell without stopping or uninstalling the core. Log out with automatic reopening of windows disabled, then log back in.
  2. Before opening talktalk, set `label=dev.talktalk.shell.core` for release or `label=dev.talktalk.shell.dev.core` for debug. Run `launchctl print "gui/$UID/$label" | grep -E '^[[:space:]]*state = running$'` in Terminal.
  3. Require a matching `state = running` line. Record the build, label, observed state and number of talktalk background-item notifications during login (including zero). Keep the task open on failure. Do not share unfiltered launchctl output.

## 4. Integration

- [x] 4.1 End-to-end of the owner-visible loop with the compiled core and fake ports: install, kill core, protocol test client observes disconnect and reconnect with a fresh snapshot, update with a new `coreVersion`. Verify: `bun test apps/core/src/daemon/e2e-lifecycle.test.ts` (compiled binary built by `bun run --cwd=apps/core build`).
- [x] 4.2 Acceptance tests covering the six metrics of the spec (plist writes over 40 cycles, serving processes over 20 starts, lane stand-ins alive, repaired exits, foreign environment keys, automatic updates per pair) using fake supervision and the Rust fake port. Verify: `bun test apps/core/src/daemon/acceptance.test.ts` reports four process metrics and `cargo test --locked -p talktalk-shell --lib inv_daemon_ -- --nocapture` reports the two native metrics. Record both in ACCEPTANCE.md.
## 5. Cross-review corrections

- [x] 5.1 Keep the settings command available after a PATH directory disappears and preserve owner repairs. Verify: `bun test ./apps/core/src/daemon/settings.test.ts ./apps/core/src/daemon/lifecycle.test.ts`.
- [x] 5.2 Preserve incomplete stop-all lane IDs and survivor PIDs in the uninstall response. Verify: `cargo test --locked -p talktalk-shell --lib incomplete_cleanup`.
- [x] 5.3 Record typed startup failures, stop the launchd retry loop on the third identical failure and show the reason in the shell. Verify: `bun test ./apps/core/src/daemon/startup.test.ts` and `cargo test --locked -p talktalk-shell --lib startup_reason`.
- [x] 5.4 Route permanent protocol mismatch through the real channel to the daemon banner without a restart. Verify: `cargo test --locked -p talktalk-shell major_version_mismatch`.
- [x] 5.5 Prevent concurrent dev and release installs from sharing the control directory. Verify: `cargo test --locked -p talktalk-shell --lib sibling_label`.
- [x] 5.6 Recheck lane confirmation before bootout. Verify: `cargo test --locked -p talktalk-shell --lib changed_lane_list`.
- [x] 5.7 Derive the shell wait and plist timeout from the drain and close bounds. Verify: `cargo test --locked -p talktalk-shell --lib close_margin`.
- [x] 5.8 Retain first-launch errors for late subscribers and expose a main-only read command. Verify: `cargo test --locked -p talktalk-shell install_banner` and `bun test ./apps/shell/test/capabilities-csp.test.ts`.
- [x] 5.9 Remove prebuilt native dependencies from automatic Bun tests and run native metrics in the Rust gate. Verify: `bun test ./apps/core/src/daemon/shell-contract.test.ts ./apps/core/src/daemon/acceptance.test.ts` and `cargo nextest run --profile ci -p talktalk-shell daemon::`.
- [x] 5.10 Record lead-approved C4 deviations in the task descriptions. Verify: `rg 'Lead-approved' openspec/changes/core-daemon-lifecycle/tasks.md`.
- [x] 5.11 Describe fixture provenance and prove a registered process survives SIGTERM with a live PID check. Verify: `bun test ./apps/core/src/daemon/acceptance.test.ts`.

- [x] 5.12 Use explanatory daemon messages without duplicating registry status labels. Verify: `bun run --cwd=design verify` and `bun test ./apps/shell/test/daemon-banner.test.ts`.

## 6. Adversarial review

- [x] 6.1 Crash restart and clean stop. Cancel scheduled relaunch on stop. Verify with `cargo test --locked -p talktalk-shell --lib stop_during_backoff`.
- [x] 6.2 Graceful shutdown. Accept signals during startup and exit cleanly on drain errors. Verify with `bun test ./apps/core/src/daemon/lifecycle.test.ts`.
- [x] 6.3 Install and repair. Offer owner repair after a move and manual retry after bootout timeout. Verify with `cargo test --locked -p talktalk-shell --lib shell_repair` and `bun test ./apps/shell/test/daemon-banner.test.ts`.
- [x] 6.4 Single instance per control directory. Distinguish a launchd lock holder from a manual instance. Verify with `bun test ./apps/core/src/daemon/lifecycle.test.ts ./apps/core/src/daemon/acceptance.test.ts`.
- [x] 6.5 Logs are bounded and redacted. Secure the log directory and launchd output before launch. Verify with `cargo test --locked -p talktalk-shell --lib private_logs`.
- [x] 6.6 Update replaces the binary and restarts gracefully. Verify staged code and version and recover on failure. Verify with `cargo test --locked -p talktalk-shell --lib staged`.
- [x] 6.7 Update replaces the binary and restarts gracefully. Include print latency in the drain deadline. Verify with `cargo test --locked -p talktalk-shell --lib close_margin`.
- [x] 6.8 Uninstall. Serialize removal with installation across processes. Verify with `cargo test --locked -p talktalk-shell --lib uninstall`.

## 7. Lead verification follow-up

- [x] 7.1 Separate the shared lock from the sibling installation check for uninstall and update. Verify with `cargo test --locked -p talktalk-shell --lib sibling`.
- [x] 7.2 Recover interrupted staged updates without clobbering unrelated files. Verify with `cargo test --locked -p talktalk-shell --lib interrupted`.
- [x] 7.3 Cancel the startup exit timer when graceful shutdown takes over. Verify with `bun test ./apps/core/src/daemon/lifecycle.test.ts`.
- [x] 7.4 Bound launchd output on repeated lock contention. Verify with `bun test ./apps/core/src/daemon/log.test.ts`.

- [x] 7.5 Allow symlinked ancestors of the private log directory in the shell while rejecting a linked directory or launchd.log. Verify with `cargo nextest run --workspace --profile ci -E 'test(inv_daemon_001_atomic_replacement_preserves_open_reader) | test(private_logs)'` under the macOS default TMPDIR.
- [x] 7.6 Apply the same log path rule to the core's startup records and pre-ready output cap. Verify with `bun test ./apps/core/src/daemon/log.test.ts ./apps/core/src/daemon/startup.test.ts`.

- [x] 7.7 Measure WebKit scroll latency with and without the daemon UI, bound row allocation and isolate the 5,000-line probe while retaining the DOM limits and < 50 ms maximum. Verify with `bunx playwright test -c apps/shell/playwright.config.ts --project=webkit review-diff`, `bunx playwright test -c apps/shell/playwright.config.ts --grep @scroll-budget --workers=1 --repeat-each=24` and `openspec validate core-daemon-lifecycle --strict`.
  - PR #33 run 49142544042 reported 68 ms. Local WebKit with five workers and eight repeats failed 3/8 probes on this branch (worst 282 ms, 275 ms to the scroll listener) and 2/8 with App and core-control from `5dd67034` (430 ms, 420 ms to the listener). The demo returns before LiveTauriShell mounts. Both builds showed delayed event delivery. The reported CI failure provides only the total.
  - Reuse and move one window of 44 rows (900 distinct rows before). Wait for stable initial geometry and run the timed probe in its own worker after the other visual tests. Playwright discovery matched all 241 tests exactly once (240 + 1). Both local review-diff cases passed (worst 19 ms). All 480 timed frames in 24 isolated runs passed (worst 41 ms). Local `bun run check:fast` exited 0. The lead will rerun the macOS visual gate.

## Final delivery

- [x] 4.3 Final gates. Verify: `openspec validate --all --strict`, `bun run check:fast`, `bun run check` with design installed and `committed --config committed.toml origin/main..HEAD` all exit 0.
  - Before the adversarial review, on 2026-12-13 after rebasing onto `5dd67034`, all four commands exited 0. Strict validation passed 18/18 and the full gate passed 18/18 including `design:verify`. The first fast run had one log rotation timeout. The isolated ten-run test and the entire fast gate passed on rerun with unchanged timeouts.
  - After 6.1–6.8, all four commands exited 0. Strict validation passed 18/18, the fast gate passed including ten runs of each changed test file, and the full gate passed 18/18 with design installed. Separately, 50 affected Bun tests, 31 Rust daemon tests and both WebKit connection tests passed. A WebKit check with simulated Tauri responses verified explicit repair, timeout retry and cancellation before lane confirmation. Real launchd was disabled throughout this review.
  - After 7.1–7.4, all four commands exited 0 with a worktree-local TMPDIR. Strict validation passed 18/18, the fast gate passed including ten runs of all 12 changed test files, and the full gate passed 18/18 including design. Separate runs passed 37 Rust daemon tests and 35 Bun daemon and invariant tests. These checks did not opt into real launchd.
  - The lead's full check on `ff8fcbbb` with the macOS default TMPDIR failed the Rust gate (48/50). Both failures reported `unsafe_log`. Reopen delivery verification for 7.5 and 7.6.
  - After 7.5–7.6 at `0508047c` with the macOS `/var/folders/.../T/` TMPDIR, all four commands exited 0. Strict validation passed 18/18, the fast gate passed including ten runs of each of 12 changed test files, and the full gate passed 18/18 including Rust and design. Standalone cargo nextest passed 51/51 with zero skips. Real launchd remained disabled.
  - After 7.7 at `26139ca7`, the lead ran `openspec validate --all --strict` and `bun run check` outside the sandbox. Both exited 0. All 18/18 steps passed, including tests (130.3 s), Rust (44.4 s), shell build, `design:verify` and gitleaks. The local fast gate recorded under 7.7 and `committed --config committed.toml origin/main..HEAD` also exited 0.
