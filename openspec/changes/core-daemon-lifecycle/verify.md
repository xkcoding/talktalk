# Verification

verified_commit: 0459fce905a3680c6194a3ad72f9d64703e08d0b
verified_at: 2026-12-13T10:43:04-07:00
executor: codex-cli 0.177.3
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 1.1 | `'bun test apps/core/src/daemon/argv.test.ts' passes and covers '--version' output shape and unknown subcommands exiting non-zero.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 1.2 | `'bun test apps/core/src/daemon/instance.test.ts' with titles naming INV-DAEMON-002, covering two concurrent starts, manual run beside a running core, and a cras` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 1.3 | `'bun test apps/core/src/daemon/settings.test.ts' (table-driven valid and invalid inputs, INV-DAEMON-003 in titles).` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 1.4 | `'bun test apps/core/src/daemon/lifecycle.test.ts' using fake store, recovery and transport ports; covers corrupt database, empty module list, drain complete, dr` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 1.5 | `'bun test apps/core/src/daemon/log.test.ts' (rotation, cap, secret-pattern redaction, no owner token) with a fake clock and temp directory.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 1.6 | `'bun test packages/protocol/test/invariant-registry.test.ts' finds every id referenced by these tests registered and every registered INV-DAEMON id tested (requ` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 2.1 | `'cargo nextest run --profile ci -p talktalk-shell daemon::plist'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 2.2 | `'cargo nextest run --profile ci -p talktalk-shell daemon::port' including a test that a reconstructed multi-app 'print' fixture using S3b excerpt values and syn` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 2.3 | `'cargo nextest run --profile ci -p talktalk-shell daemon::install' with a write counter proving INV-DAEMON-001.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 2.4 | `'cargo nextest run --profile ci -p talktalk-shell daemon::ops' including uninstall cases with zero and two running lanes against a fake core binary that records` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 2.5 | `'cargo nextest run --profile ci -p talktalk-shell daemon::detect' using a fake shell executable that exits, prints junk, and hangs.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 2.6 | `'cargo nextest run --profile ci -p talktalk-shell daemon::version' (INV-DAEMON-005 in titles).` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 2.7 | `'cargo clippy --all-targets --locked -- -D warnings' is clean and every command named in the note exists ('rg "fn (install_or_repair\|update\|start\|stop\|uninstall` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 3.1 | `Real-launchd contract test using a unique test label and a temp plist: crash relaunch after SIGKILL, requested stop stays stopped, 'kill SIGTERM' reaches the co` | pass | Lead run in the owner GUI session at 0459fce9: build exit 0; TT_REAL_LAUNCHD=1 test 1 pass (237.8 s): SIGKILL repaired, requested SIGTERM exited 0, graceful updates 20, forced kickstart -k 0, plist writes 0, setsid lane stopped after bootout |
| 3.2 | `Login-time start. manual: the owner checks one fresh login with the bundled app installed.` | deferred (owner) | Not run: needs a real logout/login. Deferred by owner decision 2026-12-13; owner checks at next login, result recorded before archive |
| 4.1 | `'bun test apps/core/src/daemon/e2e-lifecycle.test.ts' (compiled binary built by 'bun run --cwd=apps/core build').` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 4.2 | `'bun test apps/core/src/daemon/acceptance.test.ts' reports four process metrics and 'cargo test --locked -p talktalk-shell --lib inv_daemon_ -- --nocapture' rep` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.1 | `'bun test ./apps/core/src/daemon/settings.test.ts ./apps/core/src/daemon/lifecycle.test.ts'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.2 | `'cargo test --locked -p talktalk-shell --lib incomplete_cleanup'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.3 | `'bun test ./apps/core/src/daemon/startup.test.ts' and 'cargo test --locked -p talktalk-shell --lib startup_reason'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.4 | `'cargo test --locked -p talktalk-shell major_version_mismatch'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.5 | `'cargo test --locked -p talktalk-shell --lib sibling_label'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.6 | `'cargo test --locked -p talktalk-shell --lib changed_lane_list'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.7 | `'cargo test --locked -p talktalk-shell --lib close_margin'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.8 | `'cargo test --locked -p talktalk-shell install_banner' and 'bun test ./apps/shell/test/capabilities-csp.test.ts'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.9 | `'bun test ./apps/core/src/daemon/shell-contract.test.ts ./apps/core/src/daemon/acceptance.test.ts' and 'cargo nextest run --profile ci -p talktalk-shell daemon:` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.10 | `'rg 'Lead-approved' openspec/changes/core-daemon-lifecycle/tasks.md'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.11 | `'bun test ./apps/core/src/daemon/acceptance.test.ts'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 5.12 | `'bun run --cwd=design verify' and 'bun test ./apps/shell/test/daemon-banner.test.ts'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 6.1 | `'cargo test --locked -p talktalk-shell --lib stop_during_backoff'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 6.2 | `'bun test ./apps/core/src/daemon/lifecycle.test.ts'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 6.3 | `'cargo test --locked -p talktalk-shell --lib shell_repair' and 'bun test ./apps/shell/test/daemon-banner.test.ts'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 6.4 | `'bun test ./apps/core/src/daemon/lifecycle.test.ts ./apps/core/src/daemon/acceptance.test.ts'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 6.5 | `'cargo test --locked -p talktalk-shell --lib private_logs'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 6.6 | `staged code and version and recover on failure. Verify with 'cargo test --locked -p talktalk-shell --lib staged'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 6.7 | `'cargo test --locked -p talktalk-shell --lib close_margin'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 6.8 | `'cargo test --locked -p talktalk-shell --lib uninstall'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 7.1 | `'cargo test --locked -p talktalk-shell --lib sibling'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 7.2 | `'cargo test --locked -p talktalk-shell --lib interrupted'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 7.3 | `'bun test ./apps/core/src/daemon/lifecycle.test.ts'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 7.4 | `'bun test ./apps/core/src/daemon/log.test.ts'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 7.5 | `'cargo nextest run --workspace --profile ci -E 'test(inv_daemon_001_atomic_replacement_preserves_open_reader) \| test(private_logs)'' under the macOS default TMP` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 7.6 | `'bun test ./apps/core/src/daemon/log.test.ts ./apps/core/src/daemon/startup.test.ts'.` | pass | Re-run inside bun run check exit 0 at 0459fce9 (Bun tests 140.6 s PASS; Rust nextest/clippy PASS) |
| 4.3 | `'openspec validate --all --strict', 'bun run check:fast', 'bun run check' with design installed and 'committed --config committed.toml origin/main..HEAD' all ex` | pass | openspec validate --all --strict PASS; bun run check exit 0 at 0459fce9 outside the sandbox, 18/18 steps PASS (tests 140.6 s, rust 19.2 s, shell build, design:verify, gitleaks) |

## Deviations from the plan

- 3.2 (manual login-time start) is open: by the owner decision of 2026-12-13 the change merges before it, and the owner records the result before archive. Written by hand because the dispatch tool records only fully ticked changes.
- Adversarial review (Claude security reviewer, different model) ran three rounds; every finding was fixed with a red-first test (tasks 5.x, 6.x, 7.x).
