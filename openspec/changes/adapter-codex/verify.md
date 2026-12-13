# Verification

verified_commit: 353daf3253bbecfb5f66f80e5dbbe33291d193ef
verified_at: 2026-12-13T03:48:28-07:00
executor: codex-cli 0.177.3
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 4.2 | `Lead-run supervised real contract per RUN-PLAN.md (contract-launcher.ts --check then --run, TT_CODEX_CONTRACT_APPROVAL=20261213-8, host sha 58c8e90d…)` | pass | Runner status PASS on codex-cli 0.177.3 (binary cc838918…, profile 92b0eb5f…). execute: approval answered, exit 0, output TT_CODEX_INITIAL_1773. file: fileChange approval answered; lead read lane/approved.txt == 'TT_CODEX_FILE_1773\n'. interrupt: sleep 45 approval cleared, item declined, turn interrupted, backgroundTerminals/clean ok. resume (new pid 47067, epoch 2): resumed marker exit 0; denied write failed exit 1 'operation not permitted'; lead verified forbidden.txt sha d4212648… unchanged. isolationViolations 0 in all phases; run pids gone afterwards; evidence archived /tmp/tt-review/c8-evidence/run8-20261213-8-PASS. Runs 1-7 failures each fixed red-first and re-verified by the lead (bash-array revert of source files: run5 fix red 6/green 73, run6 fix red many/green 199, run7 fix red 76/green 178). |
| 10.3 | `Lead reran in the lane worktree: openspec validate adapter-codex --strict; bun run check:fast; bun run check` | pass | openspec exit 0; check:fast exit 0 (format/lint/typecheck/tests/tests --rerun-each 10 on 56 changed files PASS, css-motion skipped: no changed CSS); check exit 0 (all 18 steps PASS incl. knip, ratchets, typos, commit messages, gitleaks, boundaries, rust fmt/clippy/nextest/deny/shear, design:verify). |
| all other tasks (1.x-3.x, 4.1, 5.x-11.x) | `Covered by the lane's per-task verification commands and by the repository gates above; reviewed across prior rounds (ROUND-*.md)` | pass | 87/87 tasks checked; full gate green on HEAD 353daf32; zero merge commits; merge-tree against origin/main has no conflicts (branch already contains #29's own-tty profile change, identical hunks). |

## Deviations from the plan

- Owner decision 2026-12-13: accept Codex 0.177.3's fixed shell wrapper, tightened: allow_login_shell=false, only '/bin/zsh -c <exact probe>' accepted, zshenv reads denied in the contract profile.
- Lead technical decision: item/completed may carry source unifiedExecStartup only when bound to a verified agent item/started (codex-rs/core/src/unified_exec/async_watcher.rs:339-347).
- Denied-write probe drops inner quotes around its path (same target) so it fits inside the single-quoted wrapper.
